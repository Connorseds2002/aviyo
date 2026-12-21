// Pure flight-tracking logic (no sim, no network) so it can be tested without a simulator (FlightTest.cs).
// Field names are lower camelCase on purpose: they are the JSON the screen (ui.html) reads and flight.json stores.
using System;
using System.Collections.Generic;
using System.Linq;
using System.Text;

class Sample
{
    public double lat, lon, altFt, gsKt, hdg, vsFpm, fuelKg;
    public bool onGround;
    public double? gForce, pitchDeg, rollDeg;
    public double? simRate;                                        // 1 = real time
    public bool? paused, slew, crashed, gearDown, gearRetractable; // null: this sim doesn't tell us
    // For the flight log (Flight.Watch). null: this sim doesn't tell us, so nothing is logged for it.
    public double? flapsPct;                                       // flap handle, 0-100
    public bool? lightLanding, lightTaxi, lightBeacon, lightNav, lightStrobe, parkingBrake, spoilersArmed, autopilot;
    public int? enginesRunning, squawk;                            // squawk: the transponder code as dialled, e.g. 4721
}

class Verdict { public string text, tone; }

class Flight
{
    public Dictionary<string, object> booking; // as the crew centre sent it: id, flight, dep, arr, aircraft, simbrief...
    public string phase, title;                // title: MSFS/P3D/FSX aircraft + livery, for review
    public double startFuel, fuelUsed, lastVs;
    public long? blocksOff, takeoff, landing;
    public double? landingRate, landingG, landingPitch, landingRoll, landingGs, landingLat, landingLon;
    public int contacts; // 1 = clean landing, more = bounces
    public bool wasOnGround;
    public Verdict verdict;
    // For the crew centre's automatic checks. All nullable or false by default so an older flight.json still loads.
    public double? maxSimRate, minAirFuel, fuelOutKg, fuelInKg;
    public long pausedMs;
    public bool slew, refuelled, crashed;
    public bool? gearUp, autoland; // autoland: the autopilot was still on at touchdown (null: this sim doesn't report it)
    long lastStepAt; // private, so not saved: after an app restart the gap isn't counted as paused
    // The flight log sent with the PIREP: { t (ms), alt (ft), gs (kt), text }, e.g. "Gear down". 'seen': each item's last state,
    // saved with the flight so an app restart doesn't log everything again. Both null in an older flight.json.
    public List<Dictionary<string, object>> log;
    public Dictionary<string, string> seen;
    public const int MaxLog = 300; // the crew centre keeps no more (core/pireps.js)

    // JavaScript's Math.round (halves go up), so numbers match what the Node app sent.
    public static double Round(double x) { return Math.Floor(x + 0.5); }
    // FSUIPC and SimConnect give the squawk as BCD (4721 is 0x4721): its hex digits are the code. Null if it isn't a valid code.
    public static int? Squawk(double bcd)
    {
        string hex = ((int)bcd).ToString("X4");
        return hex.Length == 4 && hex.All(c => c >= '0' && c <= '7') ? int.Parse(hex) : (int?)null;
    }

    public static Flight Start(Dictionary<string, object> booking, Sample s, long now)
    {
        bool airborne = !s.onGround; // pilot started ACARS mid-flight
        return new Flight { booking = booking, phase = airborne ? "airborne" : "boarding", startFuel = s.fuelKg, fuelOutKg = airborne ? s.fuelKg : (double?)null,
            blocksOff = airborne ? now : (long?)null, takeoff = airborne ? now : (long?)null, lastVs = s.vsFpm, wasOnGround = s.onGround };
    }

    public void Step(Sample s, long now)
    {
        // Switches first: a light turned on in the sample that starts the takeoff is logged before "Takeoff", so it counts as on (score.js).
        Watch(s, now, "engines", s.enginesRunning, n => n == 0 ? "Engines off" : n == 1 ? "1 engine running" : n + " engines running");
        Watch(s, now, "beacon", s.lightBeacon, on => on ? "Beacon on" : "Beacon off");
        Watch(s, now, "nav", s.lightNav, on => on ? "Nav lights on" : "Nav lights off");
        Watch(s, now, "strobe", s.lightStrobe, on => on ? "Strobes on" : "Strobes off");
        Watch(s, now, "taxi", s.lightTaxi, on => on ? "Taxi lights on" : "Taxi lights off");
        Watch(s, now, "landing", s.lightLanding, on => on ? "Landing lights on" : "Landing lights off");
        Watch(s, now, "brake", s.parkingBrake, on => on ? "Parking brake set" : "Parking brake released");
        Watch(s, now, "flaps", s.flapsPct == null ? (int?)null : (int)Round(s.flapsPct.Value), p => p == 0 ? "Flaps up" : "Flaps " + p + "%");
        Watch(s, now, "gear", s.gearRetractable == false ? null : s.gearDown, down => down ? "Gear down" : "Gear up");
        Watch(s, now, "spoilers", s.spoilersArmed, on => on ? "Spoilers armed" : "Spoilers disarmed");
        Watch(s, now, "autopilot", s.autopilot, on => on ? "Autopilot on" : "Autopilot off");
        // A squawk is dialled one digit at a time: log it only once it has stayed the same for 3 s.
        if (s.squawk != null)
        {
            seen = seen ?? new Dictionary<string, string>();
            string code = s.squawk.Value.ToString("D4"), pending, since;
            if (!seen.TryGetValue("squawkDialled", out pending) || pending != code) { seen["squawkDialled"] = code; seen["squawkSince"] = now.ToString(); }
            else if (seen.TryGetValue("squawkSince", out since) && now - long.Parse(since) >= 3000) Watch(s, now, "squawk", s.squawk, c => "Squawk " + c.ToString("D4"));
        }
        if (phase == "boarding" && s.onGround && s.gsKt > 5) { phase = "taxi"; blocksOff = now; fuelOutKg = s.fuelKg; Log(s, now, "Blocks off"); }
        // gsKt > 30: a one-sample "off the ground" blip on pushback or a bumpy taxiway is not a takeoff
        if (!s.onGround && wasOnGround && takeoff == null && s.gsKt > 30) { takeoff = now; if (blocksOff == null) { blocksOff = now; fuelOutKg = s.fuelKg; } phase = "airborne"; Log(s, now, "Takeoff"); }
        if (blocksOff != null)
        {
            slew |= s.slew == true; crashed |= s.crashed == true;
            if (landing == null && s.simRate > (maxSimRate ?? 0)) maxSimRate = s.simRate;
            // The time since the last sample counts as paused if the sim is paused now.
            if (landing == null && s.paused == true && lastStepAt > 0) pausedMs += now - lastStepAt;
        }
        lastStepAt = now;
        if (!s.onGround)
        {
            if (s.fuelKg < (minAirFuel ?? double.MaxValue)) minAirFuel = s.fuelKg;
            if (s.fuelKg - minAirFuel >= 50) refuelled = true;
        }
        // shortcut: landing rate = last airborne VS sample (~5-10 Hz); good to ~20 fpm, sample per frame if staff want exact
        if (s.onGround && !wasOnGround && takeoff != null && landing == null)
        {
            landing = now; landingRate = Round(lastVs); phase = "landed"; landingG = s.gForce; landingPitch = s.pitchDeg;
            landingRoll = s.rollDeg; landingGs = Round(s.gsKt); landingLat = s.lat; landingLon = s.lon; fuelInKg = s.fuelKg;
            gearUp = s.gearDown == true || s.gearRetractable == false ? false : s.gearDown == null || s.gearRetractable == null ? (bool?)null : true;
            autoland = s.autopilot;
            Log(s, now, "Touchdown at " + landingRate + " fpm" + (autoland == true ? " (autopilot on)" : ""));
        }
        if (s.onGround && !wasOnGround && landing != null && ++contacts > 1) Log(s, now, "Bounce: touchdown " + contacts);
        // The G spike peaks just after touchdown, between samples: keep the highest for 3 s.
        if (landing != null && now - landing <= 3000 && s.gForce > (landingG ?? 0)) landingG = s.gForce;
        if (landing != null) verdict = LandingVerdict(landingRate.Value, landingG ?? 1); // the screen shows this, so the rules live only here
        if (!s.onGround) lastVs = s.vsFpm;
        wasOnGround = s.onGround;
        fuelUsed = Math.Max(0, Round((fuelOutKg ?? startFuel) - s.fuelKg)); // from blocks-off: fuel loaded after Start isn't "burned"
    }

    // Logs an item when it changes. The first reading is logged only if it's on (or not zero): "Landing lights off" at the gate is noise.
    void Watch<T>(Sample s, long now, string key, T? value, Func<T, string> text) where T : struct
    {
        if (value == null) return;
        seen = seen ?? new Dictionary<string, string>();
        string v = value.Value.ToString(), was;
        bool known = seen.TryGetValue(key, out was);
        if (known && was == v) return;
        seen[key] = v;
        if (known || !value.Value.Equals(default(T))) Log(s, now, text(value.Value));
    }

    void Log(Sample s, long now, string text)
    {
        log = log ?? new List<Dictionary<string, object>>();
        if (log.Count < MaxLog) log.Add(new Dictionary<string, object> { { "t", now }, { "alt", Round(s.altFt) }, { "gs", Round(s.gsKt) }, { "text", text } });
    }

    // How the landing felt, from the rate and peak G. tone: good | warn | bad (colours in ui.html).
    public static Verdict LandingVerdict(double rate, double g)
    {
        double fpm = Math.Abs(rate);
        if (fpm > 400 || g > 1.8) return new Verdict { text = "Hard landing", tone = "bad" };
        if (fpm > 250 || g > 1.5) return new Verdict { text = "Firm landing", tone = "warn" };
        return new Verdict { text = fpm <= 100 ? "Butter!" : "Smooth landing", tone = "good" };
    }

    // The PIREP sent to the crew centre (POST /api/acars/pirep).
    public Dictionary<string, object> Report(long now)
    {
        if (landing == null) throw new InvalidOperationException("Land before filing your PIREP.");
        object aircraft; booking.TryGetValue("aircraft", out aircraft);
        return new Dictionary<string, object> {
            { "booking_id", booking["id"] }, { "flight", booking["flight"] }, { "dep", booking["dep"] }, { "arr", booking["arr"] }, { "aircraft", aircraft },
            // Clamped to the crew centre's limits (core/pireps.js), or a crash at -6000 fpm or a very long flight could never be filed.
            { "flight_time_min", Math.Min(2000, Math.Max(1, Round((now - blocksOff.Value) / 60000.0))) }, { "fuel_kg", fuelUsed },
            { "landing_rate", Math.Max(-5000, Math.Min(2000, landingRate.Value)) },
            { "landing_lat", landingLat }, { "landing_lon", landingLon }, { "aircraft_title", title },
            { "landing_g", Round(landingG, 100) }, { "landing_pitch", Round(landingPitch, 10) }, { "landing_roll", Round(landingRoll, 10) },
            { "touchdowns", contacts }, { "sim_rate_max", Round(maxSimRate, 100) }, { "paused_s", (long)Round(pausedMs / 1000.0) },
            { "slew", slew }, { "refuelled", refuelled }, { "crashed", crashed }, { "gear_up", gearUp },
            { "fuel_out_kg", Round(fuelOutKg, 1) }, { "fuel_in_kg", Round(fuelInKg, 1) }, { "autoland", autoland },
            // The items the sim actually reported (Watch), so the crew centre can tell "off all flight" from "this sim doesn't report it".
            { "reported", seen == null ? new string[0] : seen.Keys.Where(k => k != "squawkDialled" && k != "squawkSince").ToArray() },
            { "events", log ?? new List<Dictionary<string, object>>() },
        };
    }
    static double? Round(double? x, double per) { return x == null ? null : (double?)(Round(x.Value * per) / per); } // per 100 = 2 decimals

    // What the app shows as "Last flight" after filing. pirep: the crew centre's reply ({ id, network, score, score_notes }), or empty.
    public Dictionary<string, object> LastFlight(long now, Dictionary<string, object> pirep)
    {
        object id, network, score, notes;
        pirep.TryGetValue("id", out id); pirep.TryGetValue("network", out network); pirep.TryGetValue("score", out score); pirep.TryGetValue("score_notes", out notes);
        return new Dictionary<string, object> {
            { "flight", booking["flight"] }, { "dep", booking["dep"] }, { "arr", booking["arr"] }, { "date", now }, { "pirepId", id }, { "network", network },
            { "rate", landingRate }, { "g", landingG }, { "pitch", landingPitch }, { "roll", landingRoll }, { "gs", landingGs }, { "contacts", contacts },
            { "verdict", LandingVerdict(landingRate.Value, landingG ?? 1) },
            { "score", score }, { "scoreNotes", notes }, { "log", log ?? new List<Dictionary<string, object>>() },
        };
    }
}

// X-Plane 11/12 UDP "RREF" protocol (port 49000, no plugin needed).
static class XPlane
{
    public static readonly string[][] Refs = {
        new[] { "lat", "sim/flightmodel/position/latitude" }, new[] { "lon", "sim/flightmodel/position/longitude" },
        new[] { "elevM", "sim/flightmodel/position/elevation" }, new[] { "gsMs", "sim/flightmodel/position/groundspeed" },
        new[] { "hdg", "sim/flightmodel/position/mag_psi" }, new[] { "vsFpm", "sim/flightmodel/position/vh_ind_fpm" },
        new[] { "onGround", "sim/flightmodel/failures/onground_any" }, new[] { "fuelKg", "sim/flightmodel/weight/m_fuel_total" },
        new[] { "gForce", "sim/flightmodel/forces/g_nrml" }, new[] { "pitchDeg", "sim/flightmodel/position/theta" },
        new[] { "rollDeg", "sim/flightmodel/position/phi" },
        // Optional (see Ready): for the crew centre's checks. X-Plane has no slew mode.
        new[] { "simSpeed", "sim/time/sim_speed" }, new[] { "groundSpeed", "sim/time/ground_speed" }, new[] { "paused", "sim/time/paused" },
        new[] { "crashed", "sim/flightmodel2/misc/has_crashed" }, new[] { "gearHandle", "sim/cockpit2/controls/gear_handle_down" },
        new[] { "gearRetract", "sim/aircraft/gear/acf_gear_retract" },
        // Optional: for the flight log
        new[] { "lightLanding", "sim/cockpit2/switches/landing_lights_on" }, new[] { "lightTaxi", "sim/cockpit2/switches/taxi_light_on" },
        new[] { "lightBeacon", "sim/cockpit2/switches/beacon_on" }, new[] { "lightNav", "sim/cockpit2/switches/navigation_lights_on" },
        new[] { "lightStrobe", "sim/cockpit2/switches/strobe_lights_on" }, new[] { "parkingBrake", "sim/cockpit2/controls/parking_brake_ratio" },
        new[] { "flaps", "sim/cockpit2/controls/flap_ratio" }, new[] { "speedbrake", "sim/cockpit2/controls/speedbrake_ratio" },
        new[] { "eng1", "sim/flightmodel/engine/ENGN_running[0]" }, new[] { "eng2", "sim/flightmodel/engine/ENGN_running[1]" },
        new[] { "eng3", "sim/flightmodel/engine/ENGN_running[2]" }, new[] { "eng4", "sim/flightmodel/engine/ENGN_running[3]" },
        new[] { "squawk", "sim/cockpit2/radios/actuators/transponder_code" }, new[] { "autopilot", "sim/cockpit2/autopilot/servos_on" },
    };
    const int Required = 11; // the first 11; a dataref an X-Plane version lacks must not stop tracking

    public static bool Ready(Dictionary<string, double> v) { return Refs.Take(Required).All(x => v.ContainsKey(x[0])); }

    // "RREF\0" + int32 freq + int32 index + char[400] path
    public static byte[] Request(int freqHz, int index, string dataref)
    {
        var b = new byte[413];
        Encoding.ASCII.GetBytes("RREF").CopyTo(b, 0);
        BitConverter.GetBytes(freqHz).CopyTo(b, 5);
        BitConverter.GetBytes(index).CopyTo(b, 9);
        Encoding.ASCII.GetBytes(dataref).CopyTo(b, 13);
        return b;
    }

    // Adds the values in one reply to 'into'. False if it isn't an RREF reply.
    public static bool Parse(byte[] buf, int length, Dictionary<string, double> into)
    {
        if (length < 5 || Encoding.ASCII.GetString(buf, 0, 4) != "RREF") return false;
        for (int o = 5; o + 8 <= length; o += 8)
        {
            int i = BitConverter.ToInt32(buf, o);
            if (i >= 0 && i < Refs.Length) into[Refs[i][0]] = BitConverter.ToSingle(buf, o + 4);
        }
        return true;
    }

    public static Sample ToSample(Dictionary<string, double> v)
    {
        return new Sample { lat = v["lat"], lon = v["lon"], altFt = v["elevM"] * 3.28084, gsKt = v["gsMs"] * 1.94384, hdg = v["hdg"],
            vsFpm = v["vsFpm"], onGround = v["onGround"] >= 0.5, fuelKg = v["fuelKg"], gForce = v["gForce"], pitchDeg = v["pitchDeg"], rollDeg = v["rollDeg"],
            // ground_speed is X-Plane's time acceleration, sim_speed its flight-model speed: either one is "sim rate"
            simRate = Opt(v, "simSpeed") == null && Opt(v, "groundSpeed") == null ? null : (double?)Math.Max(Opt(v, "simSpeed") ?? 1, Opt(v, "groundSpeed") ?? 1),
            paused = Flag(v, "paused"), crashed = Flag(v, "crashed"), gearDown = Flag(v, "gearHandle"), gearRetractable = Flag(v, "gearRetract"),
            lightLanding = Flag(v, "lightLanding"), lightTaxi = Flag(v, "lightTaxi"), lightBeacon = Flag(v, "lightBeacon"), lightNav = Flag(v, "lightNav"),
            lightStrobe = Flag(v, "lightStrobe"), parkingBrake = Flag(v, "parkingBrake"), flapsPct = Opt(v, "flaps") * 100,
            spoilersArmed = Opt(v, "speedbrake") == null ? null : (bool?)(Opt(v, "speedbrake") < 0), // -0.5 = armed
            enginesRunning = Opt(v, "eng1") == null ? null : (int?)new[] { "eng1", "eng2", "eng3", "eng4" }.Count(k => Flag(v, k) == true),
            squawk = Opt(v, "squawk") == null ? null : (int?)Flight.Round(Opt(v, "squawk").Value), autopilot = Flag(v, "autopilot") };
    }
    static double? Opt(Dictionary<string, double> v, string key) { double x; return v.TryGetValue(key, out x) ? x : (double?)null; }
    static bool? Flag(Dictionary<string, double> v, string key) { var x = Opt(v, key); return x == null ? null : (bool?)(x >= 0.5); }
}
