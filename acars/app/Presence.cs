// What the pilot's Discord status says while vQFA ACARS is open ("Rich Presence"). Pure, so FlightTest.cs can test it;
// DiscordIpc.cs sends it to the Discord app on this computer. Only the flight (number, route, aircraft, phase) and the
// pilot's airport are shown, never their name, pilot ID or account details. Pilots turn it off in Settings.
using System;
using System.Collections.Generic;

static class Presence
{
    // A Discord application ID is a number ("snowflake"); anything else from the server is ignored.
    public static bool ValidAppId(string id) { return id != null && System.Text.RegularExpressions.Regex.IsMatch(id, @"^\d{15,22}$"); }

    static string Text(object value, int max)
    {
        var s = Convert.ToString(value ?? "").Trim();
        return s.Length > max ? s.Substring(0, max) : s;
    }


    // flight: the flight being tracked, or null. altFt: the latest sample's altitude (null: no simulator).
    // signedIn / location: the pilot's login and current airport. site: the crew centre address (the button and the picture).
    // since: when the status started (unix ms), shown by Discord as "elapsed".
    public static Dictionary<string, object> Build(Flight flight, double? altFt, bool signedIn, string location, string site, string version, long since)
    {
        string details, state;
        if (flight != null)
        {
            var b = flight.booking ?? new Dictionary<string, object>();
            object no, dep, arr, type;
            b.TryGetValue("flight", out no); b.TryGetValue("dep", out dep); b.TryGetValue("arr", out arr); b.TryGetValue("aircraft", out type);
            details = Text(no, 12) + " · " + Text(dep, 4) + " → " + Text(arr, 4);
            string phase;
            switch (flight.phase)
            {
                case "boarding": phase = "Boarding"; break;
                case "taxi": phase = "Taxiing"; break;
                case "landed": phase = "Landed"; break;
                default: phase = altFt >= 18000 ? "Cruising at FL" + ((int)Math.Round(altFt.Value / 1000) * 10).ToString("000") : "In the air"; break;
            }
            var t = Text(type, 8);
            state = t != "" ? t + " · " + phase : phase;
        }
        else if (signedIn)
        {
            details = "Getting ready to fly";
            var at = Text(location, 4);
            state = at != "" ? "At " + at : "In the crew centre";
        }
        else { details = "Using " + Brand.Name + " ACARS"; state = "Flying with " + Brand.Name; }

        var activity = new Dictionary<string, object> {
            { "details", Text(details, 128) }, { "state", Text(state, 128) },
            { "timestamps", new Dictionary<string, object> { { "start", since / 1000 } } },
            { "assets", new Dictionary<string, object> { { "large_image", site + "/acars-logo.png" }, { "large_text", Brand.Name + " ACARS " + version } } },
        };
        if (site.StartsWith("https://"))
            activity["buttons"] = new[] { new Dictionary<string, object> { { "label", "Fly with " + Brand.Name }, { "url", site } } };
        return activity;
    }
}
