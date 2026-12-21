// vQFA ACARS: reads MSFS / P3D / FSX (SimConnect) or X-Plane 11/12 (UDP), keeps the flight, and reports to the crew centre.
// The screen (ui.html) calls Handle() through the window (Program.cs): GET /state every second, POST actions, /crew/* for booking.
// Everything runs on the window's thread (timers and awaits come back to it), so the state needs no locks.
using System;
using System.Collections;
using System.Collections.Generic;
using System.Diagnostics;
using System.IO;
using System.Linq;
using System.Net;
using System.Net.Http;
using System.Net.Sockets;
using System.Text;
using System.Text.RegularExpressions;
using System.Threading.Tasks;
using System.Web.Script.Serialization;
using Timer = System.Windows.Forms.Timer;

class Config { public string server, key; public long lastOk; public bool? discord; public bool? sound; } // discord: show the Discord status; sound: chime on staff replies (null = on)
class UpdateTry { public string version; public int attempts; } // installs started for this version that didn't leave us on it // lastOk: when the crew centre last accepted the login (ms)
class Reply { public int Status = 200; public string Type = "application/json"; public string Body; }
class CrewError : Exception { public int Status; public CrewError(string message, int status) : base(message) { Status = status; } }

class Engine
{
    static readonly JavaScriptSerializer Json = new JavaScriptSerializer { MaxJsonLength = int.MaxValue };
    static readonly string Dir = Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.ApplicationData), Brand.Name + "-ACARS");
    static readonly string ConfigFile = Path.Combine(Dir, "config.json"), FlightFile = Path.Combine(Dir, "flight.json"), LastFile = Path.Combine(Dir, "last-flight.json");
    static readonly HttpClient Http = new HttpClient { Timeout = TimeSpan.FromSeconds(15) };
    static readonly HttpClient Download = new HttpClient { Timeout = TimeSpan.FromMinutes(10) }; // the installer, on a slow connection
    static readonly string UpdateFile = Path.Combine(Dir, "update.json"), UpdateDir = Path.Combine(Path.GetTempPath(), Brand.Name + "-ACARS-update");
    static long Now() { return DateTimeOffset.UtcNow.ToUnixTimeMilliseconds(); }

    readonly string ui;
    Config config;
    Flight flight;       // survives an app restart or crash mid-flight
    object lastFlight;
    string sim, aircraft, error = "", update;
    string updateStatus; int updateProgress; // the update card: downloading (with %), ready (after this flight), installing, manual
    Sample sample;
    long sampleAt;
    long positionAt; string positionError; // the live map's last update, for the screen
    object pilot;
    IList bookings = new ArrayList();
    string connectToken, connectCode; long connectExpires; bool polling; // while logging in
    bool simConnecting;
    readonly UdpClient xp = new UdpClient(new IPEndPoint(IPAddress.Loopback, 0));
    readonly Dictionary<string, double> xpVals = new Dictionary<string, double>();
    readonly Dictionary<string, Func<Dictionary<string, object>, Task>> actions;

    public Engine(string ui)
    {
        this.ui = ui;
        ServicePointManager.SecurityProtocol |= SecurityProtocolType.Tls12; // .NET Framework apps built with csc don't offer TLS 1.2 by default
        Directory.CreateDirectory(Dir);
        config = Load<Config>(ConfigFile) ?? new Config { server = AppInfo.DefaultServer, key = "" };
        config.key = Checks.Unprotect(config.key); // Windows-encrypted on disk; a 1.0.0 plain-text key is dropped: log in again
        // Only the crew centre built into the app. A key saved for another address (older versions let pilots type one) is dropped: log in again.
        if (config.server != AppInfo.DefaultServer) config = new Config { server = AppInfo.DefaultServer, key = "", discord = config.discord, sound = config.sound };
        if (config.key != "" && Checks.LoginStale(config.lastOk, Now())) { config.key = ""; SaveConfig(); error = LoginEnded; } // works offline too
        flight = Load<Flight>(FlightFile);
        lastFlight = Load<object>(LastFile);
        actions = new Dictionary<string, Func<Dictionary<string, object>, Task>> {
            // Log in with the pilot's crew-centre account: show a code, open the crew centre's connect page in the browser,
            // and wait (PollConnect) while the pilot logs in there and types the code. See core/app-connect.js.
            { "/connect", async b => {
                var j = await Crew("/api/connect/start", "{}");
                connectToken = (string)j["token"]; connectCode = (string)j["code"];
                connectExpires = Now() + Convert.ToInt64(j["expiresIn"]) * 1000;
                CopyCode(); // the pilot only pastes it (Ctrl+V) on the crew centre page
                OpenConnectPage();
            } },
            { "/connect/open", b => { OpenConnectPage(); return Done(); } },
            { "/connect/copy", b => { CopyCode(); return Done(); } },
            { "/connect/cancel", b => { connectToken = null; return Done(); } },
            { "/refresh", b => RefreshBookings() },
            // Settings: show "using vQFA ACARS" and the flight in the pilot's Discord status, or not.
            { "/discord", b => {
                object on; config.discord = !b.TryGetValue("on", out on) || on is bool && (bool)on;
                SaveConfig(); discordTriedAt = 0; UpdatePresence(); return Done();
            } },
            // Settings: the chime when staff reply to a flight message (ui.html plays it through the window, Program.cs).
            { "/sound", b => {
                object on; config.sound = !b.TryGetValue("on", out on) || on is bool && (bool)on;
                SaveConfig(); return Done();
            } },
            { "/start", async b => {
                await RefreshBookings(); // a jumpseat or location change can't leave an old booking startable
                var booking = bookings.Cast<Dictionary<string, object>>().FirstOrDefault(x => Convert.ToString(x["id"]) == Convert.ToString(b.ContainsKey("booking_id") ? b["booking_id"] : null));
                if (booking == null) throw new Exception("Pick one of your bookings.");
                if (sample == null) throw new Exception("No simulator connected yet.");
                await Crew("/api/acars/flight/start", "{}"); // a new attempt must never inherit an abandoned path
                flight = Flight.Start(booking, sample, Now());
                flight.title = aircraft;
                SaveFlight();
                positionAt = 0; positionError = null;
                SendPosition(); // on the live map now, not 20 s from now
            } },
            { "/file", async b => {
                var f = flight; // the same flight throughout: a second click or Cancel may clear 'flight' while this one waits
                if (f == null) return;
                var r = f.Report(Now());
                r["sim"] = sim; // which simulator, so Admin > System checks can tell sims apart
                Dictionary<string, object> pirep;
                // On failure the flight stays so the pilot can retry. 409: an earlier try got through but its reply was lost.
                try { pirep = await Crew("/api/acars/pirep", Json.Serialize(r)); }
                catch (CrewError e) { if (e.Status != 409) throw; pirep = new Dictionary<string, object>(); }
                lastFlight = f.LastFlight(Now(), pirep);
                Save(LastFile, lastFlight);
                if (flight == f) { flight = null; SaveFlight(); }
                try { await RefreshBookings(); } catch { }
            } },
            { "/signout", async b => {
                if (flight != null) throw new Exception("Finish or cancel your flight before signing out.");
                try { await Crew("/api/acars/signout", "{}"); } catch { } // ends the login on the server too; offline: it expires in 30 days
                SignedOut();
            } },
            { "/abort", async b => {
                try { if (config.key != "") await Crew("/api/acars/abort", "{}"); } catch { }
                flight = null; SaveFlight();
            } },
        };

        StartXPlane();
        ConnectSim();
        Every(10000, () =>
        {
            if (Now() - sampleAt > 5000) { sim = null; aircraft = null; sample = null; ConnectSim(); SubscribeXPlane(); }
            if (flight != null) SaveFlight(); // the cheat-check flags and bounces change mid-phase; a restart mustn't lose them
            if (config.key != "" && pilot == null) RefreshBookings().ContinueWith(t => { }); // started offline: the flight screen needs the pilot
        });
        Every(100, ReadFsuipc);
        Every(2000, PollConnect);
        Every(20000, SendPosition);
        Every(5000, UpdatePresence);
        // Bookings made on the website show up by themselves; no Refresh button to press.
        Every(60000, () => { if (config.key != "" && pilot != null) RefreshBookings().ContinueWith(t => { }); });
        CheckForUpdate();
        if (config.key != "") RefreshBookings().ContinueWith(t => { if (t.IsFaulted && !offline) error = t.Exception.InnerException.Message; }, TaskScheduler.FromCurrentSynchronizationContext()); // offline: the banner says so
    }

    static Task Done() { return Task.FromResult(0); }
    static void Every(int ms, Action tick) { var t = new Timer { Interval = ms }; t.Tick += (s, e) => tick(); t.Start(); }
    static string Str(Dictionary<string, object> b, string key) { object v; return b.TryGetValue(key, out v) && v != null ? v.ToString() : ""; }
    static T Load<T>(string path) { try { return Json.Deserialize<T>(File.ReadAllText(path)); } catch { return default(T); } }
    // Written to a temp file and swapped in: a power cut mid-write can't leave a half-written flight.json.
    static void Save(string path, object value)
    {
        File.WriteAllText(path + ".tmp", Json.Serialize(value));
        if (File.Exists(path)) File.Replace(path + ".tmp", path, null); else File.Move(path + ".tmp", path);
    }
    // A locked or full disk shows an error but never stops tracking (it runs from timers and the X-Plane loop).
    void SaveFlight()
    {
        try { if (flight != null) Save(FlightFile, flight); else File.Delete(FlightFile); }
        catch (Exception e) when (e is IOException || e is UnauthorizedAccessException) { error = "Couldn't save the flight: " + e.Message; }
    }

    void OnSample(string simName, Sample s)
    {
        sim = simName; sample = s; sampleAt = Now();
        if (flight == null) return;
        var before = flight.phase;
        flight.Step(s, Now());
        if (flight.phase != before) SaveFlight();
    }

    // ---------- MSFS 2020/2024, Prepar3D, FSX: FSUIPC if the pilot has it, else SimConnect directly ----------
    readonly Fsuipc fsuipc = new Fsuipc();
    void ConnectSim() { if (!fsuipc.TryOpen()) ConnectSimConnect(); }

    void ReadFsuipc() // 10 times a second
    {
        if (!fsuipc.IsOpen) return;
        Sample s;
        try { s = fsuipc.Read(); }
        catch (Exception) { fsuipc.Close(); sim = null; aircraft = null; return; } // sim closed: the 10 s check reconnects
        aircraft = fsuipc.Title;
        if (s != null) OnSample(fsuipc.SimName + " (FSUIPC)", s);
    }

    static readonly string[][] ScVars = {
        new[] { "PLANE LATITUDE", "degrees" }, new[] { "PLANE LONGITUDE", "degrees" }, new[] { "PLANE ALTITUDE", "feet" }, new[] { "GROUND VELOCITY", "knots" },
        new[] { "PLANE HEADING DEGREES MAGNETIC", "degrees" }, new[] { "VERTICAL SPEED", "feet per minute" }, new[] { "SIM ON GROUND", "bool" },
        new[] { "FUEL TOTAL QUANTITY WEIGHT", "pounds" }, new[] { "G FORCE", "gforce" }, new[] { "PLANE PITCH DEGREES", "degrees" }, new[] { "PLANE BANK DEGREES", "degrees" },
        new[] { "SIMULATION RATE", "number" }, new[] { "IS SLEW ACTIVE", "bool" }, new[] { "CRASH FLAG", "enum" }, new[] { "GEAR TOTAL PCT EXTENDED", "percent over 100" },
        new[] { "IS GEAR RETRACTABLE", "bool" }, new[] { "ABSOLUTE TIME", "seconds" },
        // For the flight log (17 onwards)
        new[] { "LIGHT LANDING", "bool" }, new[] { "LIGHT TAXI", "bool" }, new[] { "LIGHT BEACON", "bool" }, new[] { "LIGHT NAV", "bool" },
        new[] { "LIGHT STROBE", "bool" }, new[] { "BRAKE PARKING POSITION", "bool" }, new[] { "FLAPS HANDLE PERCENT", "percent" },
        new[] { "SPOILERS ARMED", "bool" }, new[] { "GENERAL ENG COMBUSTION:1", "bool" }, new[] { "GENERAL ENG COMBUSTION:2", "bool" },
        new[] { "GENERAL ENG COMBUSTION:3", "bool" }, new[] { "GENERAL ENG COMBUSTION:4", "bool" },
        new[] { "TRANSPONDER CODE:1", "BCO16" }, new[] { "AUTOPILOT MASTER", "bool" },
    };

    async void ConnectSimConnect()
    {
        if (simConnecting) return;
        simConnecting = true;
        try
        {
            using (var sc = await SimConnect.Open(Brand.Name + " ACARS"))
            {
                foreach (var v in ScVars) await sc.AddToDataDefinition(0, v[0], v[1], SimConnect.Float64);
                await sc.RequestData(0, 0, SimConnect.PeriodVisualFrame, 5); // every 6th frame
                await sc.AddToDataDefinition(1, "TITLE", null, SimConnect.String256); // aircraft name, for the status bar and review
                await sc.RequestData(1, 1, SimConnect.PeriodSecond, 0);
                // SimConnect has no pause variable, but the sim's clock stops while paused. Only a clock stuck for over 2 s counts:
                // if the sim updates it less often than it sends samples, ordinary samples must not look paused.
                double lastSimTime = -1; long simTimeMovedAt = Now();
                await sc.Run((requestId, r) =>
                {
                    if (requestId == 1) { aircraft = SimConnect.ReadStr(r, 256); return; }
                    if (requestId != 0) return;
                    var d = ScVars.Select(_ => r.ReadDouble()).ToArray();
                    if (d[16] != lastSimTime) simTimeMovedAt = Now();
                    // SimConnect's pitch is negative when the nose is up; flip it so a normal flare shows as a positive number.
                    OnSample(SimNames.Of(sc.SimName), new Sample { lat = d[0], lon = d[1], altFt = d[2], gsKt = d[3], hdg = d[4], vsFpm = d[5], onGround = d[6] >= 0.5,
                        fuelKg = d[7] * 0.453592, gForce = d[8], pitchDeg = -d[9], rollDeg = d[10], simRate = d[11], slew = d[12] >= 0.5, crashed = d[13] != 0,
                        gearDown = d[14] >= 0.95, gearRetractable = d[15] >= 0.5, paused = Now() - simTimeMovedAt > 2000,
                        lightLanding = d[17] >= 0.5, lightTaxi = d[18] >= 0.5, lightBeacon = d[19] >= 0.5, lightNav = d[20] >= 0.5, lightStrobe = d[21] >= 0.5,
                        parkingBrake = d[22] >= 0.5, flapsPct = d[23], spoilersArmed = d[24] >= 0.5, enginesRunning = d.Skip(25).Take(4).Count(x => x >= 0.5),
                        squawk = Flight.Squawk(d[29]), autopilot = d[30] >= 0.5 });
                    lastSimTime = d[16];
                });
            }
        }
        catch { /* sim not running yet; retried every 10 s */ }
        finally { simConnecting = false; }
    }

    // ---------- X-Plane 11/12 via UDP RREF (no plugin) ----------
    async void StartXPlane()
    {
        SubscribeXPlane();
        while (true)
        {
            UdpReceiveResult r;
            try { r = await xp.ReceiveAsync(); }
            catch (SocketException) { continue; } // Windows reports "port closed" here when X-Plane isn't running
            catch (ObjectDisposedException) { return; }
            if (XPlane.Parse(r.Buffer, r.Buffer.Length, xpVals) && XPlane.Ready(xpVals)) OnSample("X-Plane", XPlane.ToSample(xpVals));
        }
    }

    void SubscribeXPlane()
    {
        for (int i = 0; i < XPlane.Refs.Length; i++)
        {
            var req = XPlane.Request(10, i, XPlane.Refs[i][1]);
            try { xp.Send(req, req.Length, "127.0.0.1", 49000); } catch (SocketException) { }
        }
    }

    // ---------- crew centre API ----------
    // The server says 401 when the login ended (30 days without opening the app, signed out on the dashboard, password reset)
    // or the account isn't active (suspended, email not confirmed). Checked when the app opens and every minute after.
    const string LoginEnded = "You've been signed out: your login ended after 30 days without use or was signed out on the crew centre, or your account isn't active. Press Log in. Any flight in progress is kept.";

    async Task<Reply> CrewRaw(string path, string body)
    {
        var key = config.key;
        var req = new HttpRequestMessage(body != null ? HttpMethod.Post : HttpMethod.Get, AppInfo.ApiServer + path); // the API address (api.vqfa.co.uk)
        req.Headers.Add("Authorization", "Bearer " + key);
        req.Headers.Add("X-ACARS-Version", AppInfo.Version); // the crew centre can ask too-old apps to update (ACARS_MIN_VERSION)
        if (body != null) req.Content = new StringContent(body, Encoding.UTF8, "application/json");
        Reply reply;
        try { using (var res = await Http.SendAsync(req)) reply = new Reply { Status = (int)res.StatusCode, Body = await res.Content.ReadAsStringAsync() }; }
        catch (Exception e) when (e is HttpRequestException || e is TaskCanceledException) { offline = true; throw; } // no answer: network down or timed out
        offline = false;
        // Remember the server accepted this login (saved at most hourly): the 30-day rule then works offline (Checks.LoginStale).
        if (reply.Status >= 200 && reply.Status < 300 && path.StartsWith("/api/acars/") && key != "" && key == config.key && Now() - config.lastOk > 3600000)
        { config.lastOk = Now(); SaveConfig(); }
        // The server no longer knows this login: forget it, so the screen offers Log in. Not if a new login came meanwhile.
        if (reply.Status == 401 && path.StartsWith("/api/acars/") && key != "" && key == config.key) { SignedOut(); error = LoginEnded; }
        return reply;
    }

    async Task<Dictionary<string, object>> Crew(string path, string body = null)
    {
        var r = await CrewRaw(path, body);
        Dictionary<string, object> j;
        try { j = Json.Deserialize<Dictionary<string, object>>(r.Body) ?? new Dictionary<string, object>(); } catch { j = new Dictionary<string, object>(); }
        if (r.Status == 401) throw new CrewError(LoginEnded, 401);
        if (r.Status < 200 || r.Status > 299) throw new CrewError(j.ContainsKey("error") ? Convert.ToString(j["error"]) : "Crew centre replied " + r.Status, r.Status);
        return j;
    }

    void CopyCode()
    {
        if (connectToken == null) return; // no login in progress
        try { System.Windows.Forms.Clipboard.SetText(connectCode); }
        catch (System.Runtime.InteropServices.ExternalException) { } // clipboard busy in another program: the code is on screen anyway
    }

    void SaveConfig() { Save(ConfigFile, new Config { server = config.server, key = Checks.Protect(config.key), lastOk = config.lastOk, discord = config.discord, sound = config.sound }); }
    bool offline; // the last crew centre request got no answer
    void SignedOut() { config.key = ""; pilot = null; bookings = new ArrayList(); SaveConfig(); }

    public static void OpenInBrowser(string url)
    {
        if (url.StartsWith("http://") || url.StartsWith("https://")) Process.Start(new ProcessStartInfo(url) { UseShellExecute = true });
    }
    void OpenConnectPage() { OpenInBrowser(config.server + "/acars/connect"); } // the pilot's normal browser, where they're logged in

    // While connecting: ask the crew centre every 2 s whether the pilot has typed the code yet.
    // One request at a time: overlapping polls can use up the one-time token out of order and lose a good login.
    async void PollConnect()
    {
        var token = connectToken;
        if (token == null || polling) return;
        if (Now() > connectExpires) { connectToken = null; error = "The code expired. Press Log in for a new one."; return; }
        polling = true;
        try
        {
            var j = await Crew("/api/connect/poll", Json.Serialize(new { token }));
            if (connectToken != token) return; // cancelled or replaced while the request was in flight
            var status = Str(j, "status");
            if (status == "expired") { connectToken = null; error = "The code expired. Press Log in for a new one."; }
            if (status == "connected")
            {
                connectToken = null; error = "";
                config.key = (string)j["key"]; config.lastOk = Now();
                SaveConfig();
                await RefreshBookings();
            }
        }
        catch { /* network blip: the next try is in 2 s */ }
        finally { polling = false; }
    }

    // Once at startup: is there a newer app on the crew centre? Then download it, check it's exactly the published installer,
    // and run it: it closes this app, updates it (settings and a saved flight are kept) and reopens it. Never mid-flight: then it
    // waits for the next start. Offline or an old server: skip, or the card links the installer. A failed download tries again
    // next start; a version that fails to install twice is left to the pilot (no update loop).
    async void CheckForUpdate()
    {
        Dictionary<string, object> j;
        try { j = await Crew("/api/acars-version"); } catch { return; }
        SetDiscordApp(j);
        var latest = Str(j, "version"); var tried = Load<UpdateTry>(UpdateFile);
        int failed = tried != null && tried.version == latest ? tried.attempts : 0;
        var plan = Checks.UpdatePlan(latest, AppInfo.Version, Str(j, "sha256"), failed);
        if (plan == "") { ForgetUpdate(); return; } // up to date (maybe just updated): clear earlier tries and downloads
        update = latest; updateStatus = plan == "download" ? "downloading" : plan;
        if (plan == "manual") return;
        string setup;
        long size; long.TryParse(Str(j, "size"), out size);
        try { setup = await DownloadSetup(latest, Str(j, "sha256"), size); }
        catch { updateStatus = "manual"; return; }
        // A signed app installs only an update signed by the same publisher (Signature.cs). An unsigned app (test builds) skips this.
        var publisher = Signature.Publisher(System.Windows.Forms.Application.ExecutablePath);
        if (!Checks.SamePublisher(publisher, Signature.Publisher(setup))) { updateStatus = "manual"; return; }
        if (flight != null) { updateStatus = "ready"; return; }
        try
        {
            // Counted before it runs: if the next start is still this version, the install failed.
            Save(UpdateFile, new UpdateTry { version = latest, attempts = failed + 1 });
            updateStatus = "installing";
            Process.Start(new ProcessStartInfo(setup, Checks.SetupArgs) { UseShellExecute = false });
            Program.ReleaseSingleInstance(); // the setup waits for the app to close (installer.iss); this one closes now
            System.Windows.Forms.Application.Exit();
        }
        catch { updateStatus = "manual"; } // blocked (antivirus?): the card links the installer
    }

    async Task<string> DownloadSetup(string version, string sha256, long size)
    {
        Directory.CreateDirectory(UpdateDir);
        var file = Path.Combine(UpdateDir, "aviyo-acars-setup-" + version + ".exe");
        if (File.Exists(file) && Checks.HashMatches(file, sha256)) return file; // downloaded at a start mid-flight
        ForgetDownloads();
        var part = file + ".part";
        using (var res = await Download.GetAsync(AppInfo.ApiServer + "/download/aviyo-acars-setup.exe", HttpCompletionOption.ResponseHeadersRead))
        {
            res.EnsureSuccessStatusCode();
            long total = res.Content.Headers.ContentLength ?? size, done = 0; // size: from the version check
            using (var from = await res.Content.ReadAsStreamAsync())
            using (var to = File.Create(part))
            {
                var buf = new byte[81920]; int n;
                while ((n = await from.ReadAsync(buf, 0, buf.Length)) > 0)
                {
                    await to.WriteAsync(buf, 0, n); done += n;
                    if (total > 0) updateProgress = (int)Math.Min(100, done * 100 / total);
                }
            }
        }
        if (!Checks.HashMatches(part, sha256)) { File.Delete(part); throw new Exception("The download doesn't match the published installer."); }
        File.Move(part, file);
        return file;
    }

    static void ForgetDownloads()
    {
        try { foreach (var f in Directory.GetFiles(UpdateDir)) File.Delete(f); } catch { } // missing, or in use: next time
    }
    static void ForgetUpdate()
    {
        try { File.Delete(UpdateFile); } catch { }
        ForgetDownloads();
    }

    async Task RefreshBookings()
    {
        var j = await Crew("/api/acars/bookings");
        pilot = j["pilot"]; bookings = (IList)j["bookings"];
    }

    async void SendPosition()
    {
        var s = sample; var f = flight;
        if (f == null || s == null || Now() - sampleAt > 10000) return;
        try
        {
            await Crew("/api/acars/position", Json.Serialize(new Dictionary<string, object> {
                { "callsign", f.booking["flight"] }, { "lat", s.lat }, { "lon", s.lon }, { "alt", Flight.Round(s.altFt) }, { "gs", Flight.Round(s.gsKt) },
                { "hdg", Flight.Round(((s.hdg % 360) + 360) % 360) }, { "dep", f.booking["dep"] }, { "arr", f.booking["arr"] } }));
            positionAt = Now(); positionError = null;
        }
        catch (Exception e) { positionError = e.Message; } // map update missed; the next one retries, and the PIREP doesn't depend on it
    }

    // ---------- Discord status (Rich Presence): Presence.cs says what, DiscordIpc.cs tells the Discord app ----------
    // The Discord application to name comes from the crew centre (/api/acars-version: DISCORD_CLIENT_ID), so it can change
    // without a new app. Nothing shows until it's known, or while the pilot has it off in Settings.
    readonly DiscordIpc discord = new DiscordIpc();
    readonly long openedAt = Now();
    string discordAppId, presenceSent, presenceStatus = "";
    bool presenceBusy; long presenceBusyAt, discordTriedAt, appIdTriedAt;

    void SetDiscordApp(Dictionary<string, object> version)
    {
        var id = Str(version, "discordAppId");
        if (Presence.ValidAppId(id)) discordAppId = id;
    }

    bool PresenceOn { get { return config.discord != false; } }

    async void UpdatePresence()
    {
        if (presenceBusy)
        {
            // Discord stopped answering mid-call: closing the pipe ends the stuck call; the next tick starts over.
            if (Now() - presenceBusyAt > 30000) discord.Dispose();
            return;
        }
        if (PresenceOn && discordAppId == null)
        {
            if (Now() - appIdTriedAt < 300000) return;
            appIdTriedAt = Now(); // started offline: ask again, every 5 minutes at most
            try { SetDiscordApp(await Crew("/api/acars-version")); } catch { }
            if (discordAppId == null) return;
        }
        var appId = discordAppId;
        Dictionary<string, object> activity = null; string json = null;
        if (PresenceOn)
        {
            var p = pilot as Dictionary<string, object>;
            long since = flight != null && flight.blocksOff != null ? flight.blocksOff.Value : openedAt;
            activity = Presence.Build(flight, sample != null ? sample.altFt : (double?)null, config.key != "", p != null ? Str(p, "location") : "",
                AppInfo.DefaultServer, AppInfo.Version, since);
            json = Json.Serialize(activity);
        }
        bool connected = discord.Connected && discord.AppId == appId;
        if (!PresenceOn && !discord.Connected) { presenceSent = null; presenceStatus = ""; return; }
        if (connected && json == presenceSent) return; // unchanged: Discord limits how often a status may change
        // Discord not running: look again every 2 minutes, quietly in the background (never a message or pop-up for the pilot).
        if (!connected && PresenceOn && Now() - discordTriedAt < 120000) return;
        presenceBusy = true; presenceBusyAt = Now();
        try
        {
            bool on = PresenceOn;
            await Task.Run(() =>
            {
                if (!on) { try { discord.SetActivity(null); } finally { discord.Dispose(); } return; } // off: clear it and let go of Discord
                if (!connected) { discordTriedAt = Now(); discord.Connect(appId); }
                discord.SetActivity(activity);
            });
            presenceSent = on ? json : null;
            presenceStatus = on ? "Showing on Discord." : "";
        }
        catch (Exception)
        {
            discord.Dispose(); presenceSent = null;
            presenceStatus = ""; // Discord closed or not installed: nothing to tell the pilot, the next try is in 2 minutes
        }
        finally { presenceBusy = false; }
    }

    // ---------- the screen's requests ----------
    public async Task<Reply> Handle(string method, string path, string body)
    {
        if (method == "GET" && path == "/") return new Reply { Type = "text/html; charset=utf-8", Body = ui };
        if (method == "GET" && path == "/state")
        {
            // Never the API key or the connect token: only the code the pilot must type.
            return new Reply { Body = Json.Serialize(new Dictionary<string, object> {
                { "config", new { server = config.server, hasKey = config.key != "" } }, { "flight", flight }, { "sim", sim }, { "aircraft", aircraft },
                { "sample", sample }, { "sampleAt", sampleAt }, { "pilot", pilot }, { "bookings", bookings }, { "error", error }, { "lastFlight", lastFlight },
                { "version", AppInfo.Version }, { "update", update }, { "updateStatus", updateStatus }, { "updateProgress", updateProgress }, { "tracking", new { positionAt, positionError } },
                { "offline", offline && config.key != "" }, // logged in, but the crew centre can't be reached: say so, don't show Log in
                { "discord", new { on = PresenceOn, status = PresenceOn ? presenceStatus : "" } }, // status: "" unless it is showing
                { "sound", config.sound != false },
                { "connect", connectToken == null ? null : new { code = connectCode, expires = connectExpires } } }) };
        }
        // The Book and Bookings screens call the crew centre through here, so the login never reaches the page.
        var crew = Checks.CrewPath(path);
        if (crew != null && (method == "GET" || method == "POST"))
        {
            try { return await CrewRaw(crew, method == "POST" ? (body == "" ? "{}" : body) : null); }
            catch (Exception e) { return new Reply { Status = 502, Body = Json.Serialize(new { error = e.Message }) }; }
        }
        Func<Dictionary<string, object>, Task> act;
        if (method != "POST" || !actions.TryGetValue(path, out act)) return new Reply { Status = 404, Body = "{}" };
        try { await act(Json.Deserialize<Dictionary<string, object>>(body == "" ? "{}" : body)); error = ""; }
        catch (Exception e) { error = e.Message; }
        return new Reply { Body = Json.Serialize(new { error }) };
    }
}
