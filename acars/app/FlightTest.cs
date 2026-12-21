// Tests for Flight.cs. build.mjs compiles and runs this before every build; "npm test" runs only this.
using System;
using System.Collections.Generic;
using System.Linq;
using System.Globalization;
using System.Web.Script.Serialization;

static class FlightTest
{
    const long Min = 60000;
    static int failed;

    static Dictionary<string, object> Booking()
    {
        return new Dictionary<string, object> { { "id", 7 }, { "flight", "QFA1" }, { "dep", "YSSY" }, { "arr", "YMML" }, { "aircraft", "B738" } };
    }
    static Sample S(double gsKt = 0, bool onGround = true, double vsFpm = 0, double fuelKg = 6000, double? gForce = null, double? pitch = null, double? roll = null)
    {
        return new Sample { lat = -33.9, lon = 151.2, altFt = 20, gsKt = gsKt, hdg = 160, vsFpm = vsFpm, onGround = onGround, fuelKg = fuelKg,
            gForce = gForce, pitchDeg = pitch, rollDeg = roll };
    }
    static void Equal(object expected, object actual, string what)
    {
        if (Equals(expected, actual) || (expected != null && actual != null && expected.ToString() == actual.ToString())) return;
        failed++;
        Console.WriteLine("FAIL " + what + ": expected " + (expected ?? "null") + ", got " + (actual ?? "null"));
    }

    static int Main()
    {
        System.Threading.Thread.CurrentThread.CurrentCulture = CultureInfo.InvariantCulture; // 1.34, not 1,34
        // A full flight, and the PIREP it builds.
        var f = Flight.Start(Booking(), S(), 0);
        try { f.Report(0); failed++; Console.WriteLine("FAIL filing before landing should throw"); } catch (InvalidOperationException) { }
        f.Step(S(gsKt: 12), 5 * Min);                                              // pushback/taxi: blocks off
        f.Step(S(gsKt: 150, onGround: false, vsFpm: 1800, fuelKg: 5900), 15 * Min); // takeoff
        f.Step(S(gsKt: 140, onGround: false, vsFpm: -160, fuelKg: 3000), 80 * Min);
        f.Step(S(gsKt: 135, onGround: true, vsFpm: -40, fuelKg: 2990), 81 * Min);   // touchdown
        f.Step(S(gsKt: 130, onGround: false, vsFpm: 50, fuelKg: 2990), (long)(81.1 * Min));       // bounce must not reset the landing
        f.Step(S(gsKt: 0, onGround: true, fuelKg: 2950), 90 * Min);
        Equal("landed", f.phase, "phase");
        Equal("{\"booking_id\":7,\"flight\":\"QFA1\",\"dep\":\"YSSY\",\"arr\":\"YMML\",\"aircraft\":\"B738\",\"flight_time_min\":85,\"fuel_kg\":3050," +
              "\"landing_rate\":-160,\"landing_lat\":-33.9,\"landing_lon\":151.2,\"aircraft_title\":null," +
              "\"landing_g\":null,\"landing_pitch\":null,\"landing_roll\":null,\"touchdowns\":2,\"sim_rate_max\":null,\"paused_s\":0," +
              "\"slew\":false,\"refuelled\":false,\"crashed\":false,\"gear_up\":null,\"fuel_out_kg\":6000,\"fuel_in_kg\":2990,\"autoland\":null,\"reported\":[],\"events\":[{\"t\":300000,\"alt\":20,\"gs\":12,\"text\":\"Blocks off\"},{\"t\":900000,\"alt\":20,\"gs\":150,\"text\":\"Takeoff\"},{\"t\":4860000,\"alt\":20,\"gs\":135,\"text\":\"Touchdown at -160 fpm\"},{\"t\":5400000,\"alt\":20,\"gs\":0,\"text\":\"Bounce: touchdown 2\"}]}",
              new JavaScriptSerializer().Serialize(f.Report(90 * Min)), "PIREP");
        Equal("Smooth landing", f.verdict.text, "verdict");

        // Starting ACARS in the air still records the landing.
        f = Flight.Start(Booking(), S(onGround: false, vsFpm: -700), 0);
        f.Step(S(onGround: false, vsFpm: -210), Min);
        f.Step(S(onGround: true), 2 * Min);
        Equal(-210, f.Report(3 * Min)["landing_rate"], "landing rate when started airborne");

        // Landing report: peak G after touchdown, bounces, verdict.
        f = Flight.Start(Booking(), S(onGround: false, vsFpm: -180), 0);
        f.Step(S(onGround: false, vsFpm: -190, gForce: 1.0, pitch: 5, roll: -1), 1000);
        f.Step(S(onGround: true, gsKt: 132, gForce: 1.1, pitch: 6.1, roll: -0.4), 2000); // touchdown
        f.Step(S(onGround: true, gForce: 1.34), 2500);                                    // spike just after: kept
        f.Step(S(onGround: false, gForce: 0.9), 3000);                                    // bounce
        f.Step(S(onGround: true, gForce: 2.5), 9000);                                     // 7 s later: not the landing G
        Equal("-190 1.34 6.1 -0.4 132 2", string.Join(" ", f.landingRate, f.landingG, f.landingPitch, f.landingRoll, f.landingGs, f.contacts), "landing report");
        Equal("Butter!", Flight.LandingVerdict(-80, 1.1).text, "butter");
        Equal("Smooth landing", Flight.LandingVerdict(-206, 1.17).text, "smooth");
        Equal("warn", Flight.LandingVerdict(-300, 1.2).tone, "firm");
        Equal("bad", Flight.LandingVerdict(-150, 2.0).tone, "a high G is hard even at a low rate");

        // Cheat/quality checks: sim rate, pause, refuel, gear-up landing, fuel out/in.
        f = Flight.Start(Booking(), S(), 0);
        f.Step(new Sample { onGround = true, simRate = 4, paused = true }, 1000);        // before blocks-off: ignored
        f.Step(new Sample { gsKt = 10, onGround = true, fuelKg = 5000, simRate = 1 }, 2000); // blocks off
        f.Step(new Sample { onGround = false, gsKt = 150, fuelKg = 4900, simRate = 2 }, 3000); // takeoff
        f.Step(new Sample { onGround = false, fuelKg = 4800, paused = true }, 10000);    // 7 s paused
        f.Step(new Sample { onGround = false, fuelKg = 4800, paused = true }, 12000);    // 2 more
        f.Step(new Sample { onGround = false, fuelKg = 4849, paused = false }, 13000);   // +49 kg: not a refuel
        f.Step(new Sample { onGround = true, fuelKg = 4840, gearDown = false, gearRetractable = true }, 14000); // gear-up touchdown
        f.Step(new Sample { onGround = true, simRate = 8, paused = true }, 20000);       // after landing: ignored
        var rep = f.Report(20000);
        Equal("2 9 False True 5000 4840", string.Join(" ", rep["sim_rate_max"], rep["paused_s"], rep["refuelled"], rep["gear_up"], rep["fuel_out_kg"], rep["fuel_in_kg"]), "checks");
        f = Flight.Start(Booking(), S(onGround: false, fuelKg: 3000), 0);
        f.Step(new Sample { onGround = false, fuelKg = 2900, slew = true }, 1000);
        f.Step(new Sample { onGround = false, fuelKg = 2950, crashed = true }, 2000);   // +50 kg in the air
        f.Step(new Sample { onGround = true, fuelKg = 2950, gearDown = false, gearRetractable = false }, 3000); // fixed gear
        rep = f.Report(3000);
        Equal("True True True False 3000", string.Join(" ", rep["refuelled"], rep["slew"], rep["crashed"], rep["gear_up"], rep["fuel_out_kg"]), "checks 2");
        Equal(null, Flight.Start(Booking(), S(onGround: false), 0).gearUp, "gear unknown before landing");

        // X-Plane RREF request and reply.
        var req = XPlane.Request(10, 2, "sim/flightmodel/position/elevation");
        Equal(413, req.Length, "RREF request length");
        Equal("sim/flightmodel/position/elevation", System.Text.Encoding.ASCII.GetString(req, 13, 34), "RREF request path");
        var reply = new byte[21];
        System.Text.Encoding.ASCII.GetBytes("RREF,").CopyTo(reply, 0);
        BitConverter.GetBytes(2).CopyTo(reply, 5); BitConverter.GetBytes(100f).CopyTo(reply, 9);
        BitConverter.GetBytes(6).CopyTo(reply, 13); BitConverter.GetBytes(1f).CopyTo(reply, 17);
        var v = new Dictionary<string, double>();
        Equal(true, XPlane.Parse(reply, reply.Length, v), "RREF reply parsed");
        Equal("elevM=100 onGround=1", string.Join(" ", v.Select(p => p.Key + "=" + p.Value)), "RREF values");
        Equal(false, XPlane.Parse(new byte[] { 68, 65, 84, 65, 42 }, 5, v), "not an RREF reply");

        // JSON the screen reads: a resumed flight.json round-trips.
        var json = new JavaScriptSerializer();
        var back = json.Deserialize<Flight>(json.Serialize(f));
        Equal(f.landingG, back.landingG, "flight.json round trip");
        Equal("QFA1", back.booking["flight"], "flight.json booking");
        var old = json.Deserialize<Flight>("{\"booking\":{\"id\":1,\"flight\":\"QFA2\",\"dep\":\"YSSY\",\"arr\":\"YMML\"},\"phase\":\"airborne\",\"startFuel\":5000,\"blocksOff\":0,\"takeoff\":0,\"contacts\":0}");
        old.Step(S(onGround: true, fuelKg: 4000), Min);
        Equal("0 False  ", string.Join(" ", old.Report(Min)["paused_s"], old.Report(Min)["slew"], old.Report(Min)["sim_rate_max"], old.Report(Min)["fuel_out_kg"]), "older flight.json still loads and files");

        // Flight log: what the crew did, sent with the PIREP and kept across an app restart.
        f = Flight.Start(Booking(), new Sample { onGround = true, fuelKg = 5000 }, 0);
        Func<Sample, Sample> at = x => { x.onGround = x.onGround || x.gsKt < 30; x.fuelKg = 5000; x.gearRetractable = true; return x; };
        f.Step(at(new Sample { lightNav = true, lightLanding = false, flapsPct = 0, enginesRunning = 0, gearDown = true, parkingBrake = true }), 1000); // at the gate
        f.Step(at(new Sample { lightNav = true, lightBeacon = true, enginesRunning = 2, gearDown = true, parkingBrake = false }), 2000);
        f.Step(at(new Sample { gsKt = 10, flapsPct = 24.6, enginesRunning = 2, gearDown = true }), 3000);       // blocks off, flaps
        var resumed = json.Deserialize<Flight>(json.Serialize(f));                                                 // app restarted
        resumed.Step(at(new Sample { gsKt = 10, flapsPct = 25, enginesRunning = 2, gearDown = true }), 3500);  // nothing changed
        resumed.Step(new Sample { gsKt = 160, altFt = 300, onGround = false, fuelKg = 5000, lightLanding = true, gearDown = false, gearRetractable = true }, 4000);
        Equal("Nav lights on|Parking brake set|Gear down|2 engines running|Beacon on|Parking brake released|Flaps 25%|Blocks off|Landing lights on|Gear up|Takeoff",
            string.Join("|", resumed.log.Select(e => e["text"])), "flight log: changes only; off/zero at the start isn't logged; a restart doesn't repeat");
        Equal("4000 300 160", string.Join(" ", resumed.log.Last()["t"], resumed.log.Last()["alt"], resumed.log.Last()["gs"]), "flight log entry: time, altitude, speed");
        resumed.Step(new Sample { onGround = true, gsKt = 130, vsFpm = 0, fuelKg = 5000 }, 5000);
        Equal(resumed.log.Count, ((System.Collections.IList)resumed.Report(5000)["events"]).Count, "the log goes with the PIREP");
        Equal("engines nav landing brake flaps gear beacon", string.Join(" ", (string[])resumed.Report(5000)["reported"]), "what the sim reported, off at the start included");
        Equal("Touchdown at 0 fpm", string.Join("|", ((System.Collections.IEnumerable)old.Report(Min)["events"]).Cast<Dictionary<string, object>>().Select(e => e["text"])), "an older flight.json starts a log");
        for (int i = 0; i < 400; i++) resumed.Step(new Sample { onGround = true, fuelKg = 5000, lightTaxi = i % 2 == 0 }, 6000 + i);
        Equal(Flight.MaxLog, resumed.log.Count, "the log stops at the crew centre's limit");

        // Transponder and autopilot: a squawk is logged once it has stayed put for 3 s, not each digit on the way.
        f = Flight.Start(Booking(), S(), 0);
        foreach (var x in new[] { new[] { 1200, 0 }, new[] { 1200, 3000 }, new[] { 4200, 4000 }, new[] { 4700, 4500 }, new[] { 4721, 5000 }, new[] { 4721, 7000 }, new[] { 4721, 8000 } })
            f.Step(new Sample { onGround = true, squawk = x[0], autopilot = x[1] == 8000 }, x[1]);
        Equal("Squawk 1200|Autopilot on|Squawk 4721", string.Join("|", f.log.Select(e => e["text"])), "squawk dialled digit by digit, then autopilot");
        // Autoland: the autopilot still on at touchdown goes with the PIREP, so staff can ask the pilot why.
        f = Flight.Start(Booking(), S(gsKt: 150, onGround: false), 0);
        f.Step(new Sample { onGround = false, gsKt = 140, vsFpm = -150, autopilot = true }, 1000);
        f.Step(new Sample { onGround = true, gsKt = 135, autopilot = true }, 2000);
        Equal("True Touchdown at -150 fpm (autopilot on)", f.Report(2000)["autoland"] + " " + f.log.Last()["text"], "autoland reported and logged");
        f = Flight.Start(Booking(), S(gsKt: 150, onGround: false), 0);
        f.Step(new Sample { onGround = false, gsKt = 140, autopilot = true }, 1000);
        f.Step(new Sample { onGround = false, gsKt = 140, autopilot = false }, 1500); // disconnected on short final
        f.Step(new Sample { onGround = true, gsKt = 135, autopilot = false }, 2000);
        Equal(false, f.Report(2000)["autoland"], "autopilot off before touchdown: not an autoland");
        Equal("4721 1200 null null", string.Join(" ", Flight.Squawk(0x4721), Flight.Squawk(0x1200), Flight.Squawk(0x1289) ?? (object)"null", Flight.Squawk(-1) ?? (object)"null"), "BCD squawk from FSUIPC and SimConnect");

        // A one-sample "airborne" blip while taxiing isn't a takeoff, so the gate isn't logged as a landing.
        f = Flight.Start(Booking(), S(), 0);
        f.Step(S(gsKt: 12), Min);
        f.Step(S(gsKt: 12, onGround: false), Min + 100);
        f.Step(S(gsKt: 12), Min + 200);
        Equal("taxi ", f.phase + " " + f.landing, "taxi blip");
        // Fuel loaded after pressing Start isn't counted as burned; a crash's wild numbers stay fileable.
        f = Flight.Start(Booking(), S(fuelKg: 2000), 0);
        f.Step(S(gsKt: 12, fuelKg: 8000), Min);
        f.Step(S(gsKt: 150, onGround: false, vsFpm: -7000, fuelKg: 7000), 2 * Min);
        f.Step(S(gsKt: 150, onGround: true, fuelKg: 7000), 3 * Min);
        Equal("1000 -5000", f.Report(3 * Min)["fuel_kg"] + " " + f.Report(3 * Min)["landing_rate"], "fuel from blocks-off; landing rate clamped");

        // The login on disk (Checks.cs): Windows-encrypted, never plain text; anything unreadable means "log in again".
        var stored = Checks.Protect("ab12cd34");
        Equal(true, stored.StartsWith("dpapi:") && !stored.Contains("ab12cd34"), "login not stored in plain text");
        Equal("ab12cd34", Checks.Unprotect(stored), "login read back on this Windows account");
        Equal("", Checks.Unprotect("ab12cd34"), "a plain-text key from 1.0.0 is dropped");
        Equal("", Checks.Unprotect("dpapi:AAAA"), "unreadable (another computer) means log in again");
        Equal("", Checks.Protect("") + Checks.Unprotect(null), "signed out stays signed out");

        const long Day = 86400000;
        Equal("False True False", Checks.LoginStale(1000, 1000 + 29 * Day) + " " + Checks.LoginStale(1000, 1000 + 31 * Day) + " " + Checks.LoginStale(0, 99 * Day),
            "30 days without the server accepting the login: log in again, offline too; unknown: the server decides");

        // The paths that keep the API key safe (Checks.cs).
        Equal("/api/acars/book/map", Checks.CrewPath("/crew/book/map"), "booking path passed on");
        Equal(null, Checks.CrewPath("/crew/metar?icao=YSSY"), "the globe's paths are gone with it");
        Equal("/api/acars/book/cancel", Checks.CrewPath("/crew/book/cancel"), "cancelling a booking passed on");
        Equal("/api/acars/airport-weather", Checks.CrewPath("/crew/airport-weather"), "airport weather passed on");
        Equal(null, Checks.CrewPath("/crew/weather"), "the old name is refused");
        Equal(null, Checks.CrewPath("/crew/../pirep"), "other paths refused");
        Equal(null, Checks.CrewPath("/crew/book?x=1"), "extra query refused");
        Equal("/api/acars/message", Checks.CrewPath("/crew/message"), "a flight message passed on");
        Equal("/api/acars/messages", Checks.CrewPath("/crew/messages"), "the replies passed on");
        Equal(null, Checks.CrewPath("/crew/messages/1"), "one message by id not passed on");
        Equal(true, Checks.CompareVersions("1.10.0", "1.9.2") > 0 && Checks.CompareVersions("1.0", "1.0.0") == 0, "versions compare as numbers");
        Equal(true, Checks.CompareVersions("0.0.1A", "0.0.1") > 0 && Checks.CompareVersions("0.0.1B", "0.0.1a") > 0 && Checks.CompareVersions("0.0.2", "0.0.1B") > 0 && Checks.CompareVersions("0.0.1A", "0.0.1A") == 0, "a letter at the end counts last");
        Equal("download", Checks.UpdatePlan("0.0.1B", "0.0.1A", new string('a', 64), 0), "a version with a letter is offered as an update");

        // Automatic updates (Checks.UpdatePlan, HashMatches).
        var hash = new string('a', 64);
        Equal("download", Checks.UpdatePlan("1.2.0", "1.1.0", hash, 0), "newer version with a hash: download and install");
        Equal("download", Checks.UpdatePlan("1.2.0", "1.1.0", hash, 1), "one failed install: try once more");
        Equal("manual", Checks.UpdatePlan("1.2.0", "1.1.0", hash, 2), "failed twice: stop retrying, the card links the installer");
        Equal("manual", Checks.UpdatePlan("1.2.0", "1.1.0", null, 0), "older server sends no hash: manual download only");
        Equal("manual", Checks.UpdatePlan("1.2.0", "1.1.0", "abc", 0), "a broken hash is never trusted");
        Equal("", Checks.UpdatePlan("1.1.0", "1.1.0", hash, 0), "same version: nothing");
        Equal("", Checks.UpdatePlan("1.0.9", "1.1.0", hash, 0), "never downgrades");
        Equal("", Checks.UpdatePlan(null, "1.1.0", hash, 0), "nothing published");
        Equal("", Checks.UpdatePlan("2.0.0\\..\\x", "1.1.0", hash, 0), "a version that isn't a plain number is ignored (it names the download file)");
        Equal("True True False False", Checks.SamePublisher(null, null) + " " + Checks.SamePublisher("CN=vQFA", "CN=vQFA") + " "
            + Checks.SamePublisher("CN=vQFA", null) + " " + Checks.SamePublisher("CN=vQFA", "CN=Someone else"), "a signed app only installs its own publisher's updates");
        var tmp = System.IO.Path.GetTempFileName();
        System.IO.File.WriteAllText(tmp, "abc");
        Equal(true, Checks.HashMatches(tmp, "BA7816BF8F01CFEA414140DE5DAE2223B00361A396177A9CB410FF61F20015AD"), "hash of the download matches, any case");
        Equal(false, Checks.HashMatches(tmp, "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ae"), "a different file is refused");
        System.IO.File.Delete(tmp);

        // The Discord status (Presence.cs): the flight and phase, never the pilot's name.
        Equal(true, Presence.ValidAppId("123456789012345678") && !Presence.ValidAppId("abc") && !Presence.ValidAppId("") && !Presence.ValidAppId(null), "only a Discord ID is used");
        const string Site = "https://crew.vqfa.co.uk";
        var idle = Presence.Build(null, null, false, "", Site, "1.2.0", 1700000000000);
        Equal("Using " + Brand.Name + " ACARS|Flying with " + Brand.Name, idle["details"] + "|" + idle["state"], "signed out: just the app");
        Equal(1700000000L, ((Dictionary<string, object>)idle["timestamps"])["start"], "elapsed time in seconds");
        Equal(Site + "/acars-logo.png", ((Dictionary<string, object>)idle["assets"])["large_image"], "the vQFA picture from the crew centre");
        Equal(Site, ((Dictionary<string, object>[])idle["buttons"])[0]["url"], "a button to the crew centre");
        var ready = Presence.Build(null, null, true, "YSSY", Site, "1.2.0", 0);
        Equal("Getting ready to fly|At YSSY", ready["details"] + "|" + ready["state"], "signed in: where the pilot is");
        var fl = Flight.Start(Booking(), S(), 0);
        var shown = Presence.Build(fl, 20, true, "YSSY", Site, "1.2.0", 0);
        Equal("QFA1 · YSSY → YMML|B738 · Boarding", shown["details"] + "|" + shown["state"], "flight, route, aircraft and phase");
        fl.phase = "airborne";
        Equal("B738 · Cruising at FL350", Presence.Build(fl, 34900, true, "", Site, "1.2.0", 0)["state"], "cruise level");
        Equal("B738 · In the air", Presence.Build(fl, 9000, true, "", Site, "1.2.0", 0)["state"], "climbing or descending");
        Equal(false, Presence.Build(null, null, false, "", "http://localhost:3000", "1.2.0", 0).ContainsKey("buttons"), "no button to a test server");

        Console.WriteLine(failed == 0 ? "Flight tests passed." : failed + " flight test(s) failed.");
        return failed == 0 ? 0 : 1;
    }
}
