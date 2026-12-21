// The paths that keep the pilot's API key safe, plus version comparison and the update checks. Kept apart from Engine.cs so FlightTest.cs can test them.
// (The crew centre address is built in and checked by build.mjs.)
using System;
using System.IO;
using System.Security.Cryptography;
using System.Text;
using System.Text.RegularExpressions;

static class Checks
{
    // The app's login on disk: encrypted by Windows (DPAPI) for this Windows account, so a copied config.json is useless
    // on another computer or account. "" (signed out) stays "".
    public static string Protect(string key)
    {
        return key == "" ? "" : "dpapi:" + Convert.ToBase64String(ProtectedData.Protect(Encoding.UTF8.GetBytes(key), null, DataProtectionScope.CurrentUser));
    }

    // The crew centre ends a login after 30 days without use (core/auth.js APP_DAYS). The app applies the same rule itself
    // from when the server last accepted the login, so it holds even offline. lastOk 0 = not known yet: the server decides.
    public static bool LoginStale(long lastOk, long now) { return lastOk > 0 && now - lastOk > 30L * 86400000; }

    // "" when there's nothing usable: signed out, unreadable here (another computer or account), or a 1.0.0 plain-text
    // API key. The pilot then presses Log in, and gets an app login that expires instead of the permanent key.
    public static string Unprotect(string stored)
    {
        if (stored == null || !stored.StartsWith("dpapi:")) return "";
        try { return Encoding.UTF8.GetString(ProtectedData.Unprotect(Convert.FromBase64String(stored.Substring(6)), null, DataProtectionScope.CurrentUser)); }
        catch (Exception) { return ""; }
    }

    // The Book and Bookings screens' requests the app passes on to the crew centre (with the login): only these, or null.
    public static string CrewPath(string path)
    {
        var m = Regex.Match(path, @"^/crew/(book/map|book|book/cancel|jumpseat|message|messages|airport-weather)$");
        return m.Success ? "/api/acars/" + m.Groups[1].Value : null;
    }

    // > 0 if version a is newer than b ("1.10.0" > "1.9.2"). A letter at the end counts last: 0.0.1 < 0.0.1A < 0.0.1B < 0.0.2.
    public static int CompareVersions(string a, string b)
    {
        string la = Regex.Match(a, "[A-Za-z]$").Value.ToUpperInvariant(), lb = Regex.Match(b, "[A-Za-z]$").Value.ToUpperInvariant();
        var x = a.Substring(0, a.Length - la.Length).Split('.'); var y = b.Substring(0, b.Length - lb.Length).Split('.');
        for (int i = 0; i < Math.Max(x.Length, y.Length); i++)
        {
            int p, q;
            int.TryParse(i < x.Length ? x[i] : "0", out p); int.TryParse(i < y.Length ? y[i] : "0", out q);
            if (p != q) return p.CompareTo(q);
        }
        return string.CompareOrdinal(la, lb);
    }

    // What to do about the crew centre's version when the app opens: "" nothing (up to date, or not a plain version number),
    // "manual" (the update card links the installer: an older server that sends no hash, or this version failed to install twice),
    // or "download" (fetch it, check the hash, install).
    public static string UpdatePlan(string latest, string current, string sha256, int failedInstalls)
    {
        if (latest == null || !Regex.IsMatch(latest, @"^\d{1,5}(\.\d{1,5}){0,3}[A-Za-z]?$") || CompareVersions(latest, current) <= 0) return "";
        if (sha256 == null || !Regex.IsMatch(sha256, "^[0-9a-f]{64}$") || failedInstalls >= 2) return "manual";
        return "download";
    }

    // Is this file exactly the installer the crew centre published? A cut-off or altered download is never run.
    public static bool HashMatches(string path, string sha256)
    {
        using (var sha = SHA256.Create())
        using (var file = File.OpenRead(path))
            return BitConverter.ToString(sha.ComputeHash(file)).Replace("-", "").ToLowerInvariant() == (sha256 ?? "").ToLowerInvariant();
    }

    // May the app (signed by `app`, or null if unsigned) run an installer signed by `setup`? Unsigned apps: yes, the hash
    // check is all there is. Signed apps: only the same publisher, never an unsigned or differently signed installer.
    public static bool SamePublisher(string app, string setup) { return app == null || app == setup; }

    // Inno Setup: a progress window only (no wizard pages, no questions); /AUTOUPDATE makes installer.iss wait for the app
    // to close and reopen it afterwards.
    public const string SetupArgs = "/SILENT /SUPPRESSMSGBOXES /NORESTART /SP- /AUTOUPDATE";
}
