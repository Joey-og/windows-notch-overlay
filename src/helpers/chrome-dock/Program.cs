using System;
using System.Collections.Generic;
using System.Linq;
using System.Text.Json;
using System.Windows.Automation;
using System.Windows;

internal sealed record RectDto(double X, double Y, double Width, double Height);

internal sealed record NamedRectDto(string Name, double X, double Y, double Width, double Height);

internal sealed record ChromeDockPayload(
    bool Found,
    RectDto? Window,
    IReadOnlyList<RectDto> Tabs,
    RectDto? Omnibox,
    RectDto? InstallIcon,
    RectDto? OmniboxActions,
    IReadOnlyList<NamedRectDto> OmniboxButtons
);

// One-shot helper: reads Chrome's UI Automation tree once and prints a single
// JSON object on stdout, mirroring the media-session / notifications helpers.
// All rectangles are physical screen pixels (UI Automation coordinates); the
// caller converts them to Electron DIPs with the display scale factor.
internal static class Program
{
    private static readonly JsonSerializerOptions JsonOptions = new()
    {
        PropertyNamingPolicy = JsonNamingPolicy.CamelCase
    };

    private static readonly ChromeDockPayload NotFound = new(
        false, null, Array.Empty<RectDto>(), null, null, null, Array.Empty<NamedRectDto>());

    private static int Main(string[] args)
    {
        try
        {
            var hwnd = IntPtrArg(args, "--hwnd=");
            var pid = IntArg(args, "--pid=");
            var window = ResolveChromeWindow(hwnd, pid);
            if (window is null)
            {
                Write(NotFound);
                return 0;
            }

            var windowRect = ToRect(window.Current.BoundingRectangle);
            var tabs = FindTabs(window);
            var omnibox = FindOmnibox(window, windowRect);
            var buttons = omnibox is null
                ? new List<NamedRectDto>()
                : FindOmniboxButtons(window, omnibox);
            var installIcon = PickInstallIcon(buttons);
            var actions = buttons.Count == 0
                ? null
                : Union(buttons.Select(button => new RectDto(button.X, button.Y, button.Width, button.Height)));

            Write(new ChromeDockPayload(true, windowRect, tabs, omnibox, installIcon, actions, buttons));
            return 0;
        }
        catch (Exception error)
        {
            Console.Error.WriteLine(error.Message);
            Write(NotFound);
            return 0;
        }
    }

    private static long IntPtrArg(string[] args, string prefix)
    {
        var raw = args.FirstOrDefault(arg => arg.StartsWith(prefix, StringComparison.OrdinalIgnoreCase));
        var value = raw?.Substring(prefix.Length);
        return long.TryParse(value, out var parsed) ? parsed : 0;
    }

    private static int IntArg(string[] args, string prefix)
    {
        var raw = args.FirstOrDefault(arg => arg.StartsWith(prefix, StringComparison.OrdinalIgnoreCase));
        var value = raw?.Substring(prefix.Length);
        return int.TryParse(value, out var parsed) ? parsed : 0;
    }

    private static AutomationElement? ResolveChromeWindow(long hwndValue, int pid)
    {
        AutomationElement? element = null;

        if (hwndValue != 0)
        {
            try
            {
                element = AutomationElement.FromHandle(new IntPtr(hwndValue));
            }
            catch
            {
                element = null;
            }

            // The foreground handle can race a focus change; never trust a
            // handle that now belongs to a different process than expected.
            if (element is not null && pid > 0 && element.Current.ProcessId != pid)
            {
                element = null;
            }
        }

        if (element is null && pid > 0)
        {
            var condition = new PropertyCondition(AutomationElement.ProcessIdProperty, pid);
            var candidates = AutomationElement.RootElement.FindAll(TreeScope.Children, condition);
            foreach (AutomationElement candidate in candidates)
            {
                var className = candidate.Current.ClassName ?? string.Empty;
                if (className.StartsWith("Chrome_WidgetWin_", StringComparison.OrdinalIgnoreCase))
                {
                    element = candidate;
                    break;
                }
                element ??= candidate;
            }
        }

        return element;
    }

    private static List<RectDto> FindTabs(AutomationElement window)
    {
        var condition = new PropertyCondition(AutomationElement.ControlTypeProperty, ControlType.TabItem);
        var elements = window.FindAll(TreeScope.Descendants, condition);
        var tabs = new List<RectDto>();
        foreach (AutomationElement element in elements)
        {
            var rect = ToRect(element.Current.BoundingRectangle);
            if (rect is not null && rect.Width > 0 && rect.Height > 0)
            {
                tabs.Add(rect);
            }
        }
        return tabs;
    }

    private static RectDto? FindOmnibox(AutomationElement window, RectDto? windowRect)
    {
        // Chrome's address/search bar is the widest Edit control near the top
        // of the window. Its UIA name is localized, so geometry is the stable
        // signal; the name is only a tie-breaker.
        var condition = new PropertyCondition(AutomationElement.ControlTypeProperty, ControlType.Edit);
        var elements = window.FindAll(TreeScope.Descendants, condition);
        RectDto? best = null;
        var bestScore = double.MinValue;
        foreach (AutomationElement element in elements)
        {
            var rect = ToRect(element.Current.BoundingRectangle);
            if (rect is null || rect.Width < 200 || rect.Height <= 0)
            {
                continue;
            }
            if (windowRect is not null && rect.Y > windowRect.Y + 200)
            {
                continue;
            }

            var name = element.Current.Name ?? string.Empty;
            var score = rect.Width;
            if (name.Contains("Address", StringComparison.OrdinalIgnoreCase)
                || name.Contains("Search", StringComparison.OrdinalIgnoreCase))
            {
                score += 10000;
            }

            if (score > bestScore)
            {
                bestScore = score;
                best = rect;
            }
        }
        return best;
    }

    private static List<NamedRectDto> FindOmniboxButtons(AutomationElement window, RectDto omnibox)
    {
        // The page-action buttons (install/computer icon, bookmark star, ...)
        // live inside the omnibox pill at its right end in current Chrome.
        var condition = new PropertyCondition(AutomationElement.ControlTypeProperty, ControlType.Button);
        var elements = window.FindAll(TreeScope.Descendants, condition);
        var buttons = new List<NamedRectDto>();
        foreach (AutomationElement element in elements)
        {
            var rect = ToRect(element.Current.BoundingRectangle);
            if (rect is null || rect.Width <= 0 || rect.Height <= 0)
            {
                continue;
            }

            var centerY = rect.Y + rect.Height / 2;
            var insideVertically = centerY >= omnibox.Y - 4 && centerY <= omnibox.Y + omnibox.Height + 4;
            var insideHorizontally = rect.X >= omnibox.X - 4 && rect.X + rect.Width <= omnibox.X + omnibox.Width + 48;
            if (insideVertically && insideHorizontally)
            {
                buttons.Add(new NamedRectDto(element.Current.Name ?? string.Empty, rect.X, rect.Y, rect.Width, rect.Height));
            }
        }

        return buttons.OrderBy(button => button.X).ToList();
    }

    private static RectDto? PickInstallIcon(List<NamedRectDto> buttons)
    {
        if (buttons.Count == 0)
        {
            return null;
        }

        // Best signal: the button's accessible name mentions installing the
        // app/site (English and Turkish names are matched; other locales fall
        // back to position below).
        var named = buttons.FirstOrDefault(button =>
            button.Name.Contains("install", StringComparison.OrdinalIgnoreCase)
            || button.Name.Contains("تثبيت", StringComparison.Ordinal)
            || button.Name.Contains("yükle", StringComparison.OrdinalIgnoreCase)
            || button.Name.Contains("kur", StringComparison.OrdinalIgnoreCase));
        if (named is not null)
        {
            return named;
        }

        // Positional fallback: inside the omnibox the bookmark star is the
        // rightmost button, so the install/computer icon is the one directly
        // before it. With a single in-omnibox button we cannot tell it apart
        // from the star, so report nothing and let the caller anchor to the
        // actions container instead.
        if (buttons.Count >= 2)
        {
            return buttons[^2];
        }

        return null;
    }

    private static RectDto? Union(IEnumerable<RectDto> rects)
    {
        var list = rects.ToList();
        if (list.Count == 0)
        {
            return null;
        }

        var left = list.Min(rect => rect.X);
        var top = list.Min(rect => rect.Y);
        var right = list.Max(rect => rect.X + rect.Width);
        var bottom = list.Max(rect => rect.Y + rect.Height);
        return new RectDto(left, top, right - left, bottom - top);
    }

    private static RectDto? ToRect(Rect rect)
    {
        if (rect.IsEmpty || double.IsInfinity(rect.X) || double.IsInfinity(rect.Y))
        {
            return null;
        }
        return new RectDto(rect.X, rect.Y, rect.Width, rect.Height);
    }

    private static void Write(ChromeDockPayload payload)
    {
        Console.OutputEncoding = System.Text.Encoding.UTF8;
        Console.WriteLine(JsonSerializer.Serialize(payload, JsonOptions));
    }
}
