// Reads the aircraft through FSUIPC (FSUIPC7 for MSFS 2020/2024, FSUIPC4-6 for FSX and P3D), using the
// FSUIPC Client DLL for .NET by Paul Henty (fsuipcClient.dll, downloaded by build.mjs). Pilots without FSUIPC
// fall back to SimConnect.cs. Offsets and units: "FSUIPC7 Offsets Status.pdf" in FSUIPC's Documents folder.
using System;
using System.Linq;
using FSUIPC;

class Fsuipc
{
    const string Group = "acars";
    const double TwoTo32 = 65536.0 * 65536.0;
    readonly Offset<long> lat = new Offset<long>(Group, 0x0560), lon = new Offset<long>(Group, 0x0568), alt = new Offset<long>(Group, 0x0570);
    readonly Offset<int> pitch = new Offset<int>(Group, 0x0578), bank = new Offset<int>(Group, 0x057C);
    readonly Offset<uint> hdgTrue = new Offset<uint>(Group, 0x0580);
    readonly Offset<short> magVar = new Offset<short>(Group, 0x02A0), onGround = new Offset<short>(Group, 0x0366);
    readonly Offset<int> gs = new Offset<int>(Group, 0x02B4), vs = new Offset<int>(Group, 0x02C8), fuelLb = new Offset<int>(Group, 0x126C);
    readonly Offset<double> gForce = new Offset<double>(Group, 0x1140);
    // For the crew centre's checks. Gear positions: 0 = up, 16383 = down.
    readonly Offset<short> simRate = new Offset<short>(Group, 0x0C1A), paused = new Offset<short>(Group, 0x0264), slew = new Offset<short>(Group, 0x05DC),
        crashed = new Offset<short>(Group, 0x0840);
    readonly Offset<int> gearLeft = new Offset<int>(Group, 0x0BF4), gearRight = new Offset<int>(Group, 0x0BF0);
    readonly Offset<byte> gearRetractable = new Offset<byte>(Group, 0x060C);
    readonly Offset<string> title = new Offset<string>(Group, 0x3D00, 256);
    // For the flight log. Lights bits: 0 nav, 1 beacon, 2 landing, 3 taxi, 4 strobes. Flap handle: 0-16383. Engines: combustion flags.
    readonly Offset<ushort> lights = new Offset<ushort>(Group, 0x0D0C);
    readonly Offset<short> parkingBrake = new Offset<short>(Group, 0x0BC8);
    readonly Offset<int> flapsHandle = new Offset<int>(Group, 0x0BDC), spoilersArmed = new Offset<int>(Group, 0x0BCC), autopilot = new Offset<int>(Group, 0x07BC);
    readonly Offset<short> squawk = new Offset<short>(Group, 0x0354); // BCD
    readonly Offset<short>[] engines = { new Offset<short>(Group, 0x0894), new Offset<short>(Group, 0x092C), new Offset<short>(Group, 0x09C4), new Offset<short>(Group, 0x0A5C) };
    // While loading or in the main menu FSUIPC returns zeros, which would look like a takeoff from 0°N 0°E.
    readonly Offset<byte> loading = new Offset<byte>(Group, 0x3364), inMainMenu = new Offset<byte>(Group, 0x062B);

    public string SimName, Title;
    public bool IsOpen { get { return FSUIPCConnection.IsOpen; } }

    // True if FSUIPC is running with a simulator behind it.
    public bool TryOpen()
    {
        if (FSUIPCConnection.IsOpen) return true;
        try { FSUIPCConnection.Open(); }
        catch (FSUIPCException) { return false; }
        SimName = SimNames.Of(FSUIPCConnection.FlightSimVersionConnected.Simulator.ToString());
        return true;
    }

    public void Close() { FSUIPCConnection.Close(); }

    // One reading, or null while the sim isn't in a flight. Throws FSUIPCException if the simulator has gone.
    public Sample Read()
    {
        FSUIPCConnection.Process(Group);
        Title = title.Value;
        if (loading.Value != 0 || inMainMenu.Value != 0) return null;
        double hdg = hdgTrue.Value * 360.0 / TwoTo32 - magVar.Value * 360.0 / 65536.0; // magnetic, like SimConnect's PLANE HEADING DEGREES MAGNETIC
        return new Sample {
            lat = lat.Value * 90.0 / (10001750.0 * TwoTo32), lon = lon.Value * 360.0 / (TwoTo32 * TwoTo32),
            altFt = alt.Value / TwoTo32 * 3.28084, gsKt = gs.Value / 65536.0 * 1.94384, hdg = (hdg % 360 + 360) % 360,
            vsFpm = vs.Value * 60 * 3.28084 / 256, onGround = onGround.Value != 0, fuelKg = fuelLb.Value * 0.453592, gForce = gForce.Value,
            pitchDeg = -pitch.Value * 360.0 / TwoTo32, // FS pitch is negative nose-up; flipped so a flare reads positive
            rollDeg = bank.Value * 360.0 / TwoTo32,
            simRate = simRate.Value / 256.0, paused = paused.Value != 0, slew = slew.Value != 0, crashed = crashed.Value != 0,
            gearDown = gearLeft.Value > 15500 && gearRight.Value > 15500, gearRetractable = gearRetractable.Value != 0,
            lightNav = (lights.Value & 1) != 0, lightBeacon = (lights.Value & 2) != 0, lightLanding = (lights.Value & 4) != 0,
            lightTaxi = (lights.Value & 8) != 0, lightStrobe = (lights.Value & 16) != 0, parkingBrake = parkingBrake.Value != 0,
            flapsPct = flapsHandle.Value * 100.0 / 16383, spoilersArmed = spoilersArmed.Value != 0, enginesRunning = engines.Count(e => e.Value != 0),
            squawk = Flight.Squawk((ushort)squawk.Value), autopilot = autopilot.Value != 0,
        };
    }
}

// Simulator names pilots recognise, from FSUIPC's version or SimConnect's internal name.
static class SimNames
{
    public static string Of(string raw)
    {
        switch (raw)
        {
            case "MSFS": case "KittyHawk": return "MSFS 2020";
            case "MSFS2024": case "SunRise": return "MSFS 2024";
            case "Prepar3d": case "Prepar3dx64": return "Prepar3D";
            case "FSX": case "FSX-SE": return "FSX";
            default: return raw.StartsWith("Lockheed Martin") ? "Prepar3D" : raw.StartsWith("Microsoft Flight Simulator X") ? "FSX" : raw;
        }
    }
}
