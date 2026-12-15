import { readFileSync, existsSync } from "node:fs";
import { describe, expect, it } from "vitest";
import {
  classifyRowState,
  discoverUpcomingCentHomeDates,
  evaluateTargetDateAvailability,
  parseCisiaCalendarHtml,
} from "../src/lib/calendar-parser";
import {
  formatIsoToDdmmyyyy,
  isWithinMonitoredDateRange,
  parseDdmmyyyyToIso,
  parseFlexibleInputDateToIso,
} from "../src/lib/dates";

const SAMPLE_HTML = `
<html>
<body>
<table id="calendario" class="tablesorter">
  <thead>
    <tr class="head">
      <th>FORMAT</th>
      <th>UNIVERSITY</th>
      <th>REGION / FOREIGN COUNTRY</th>
      <th>CITY</th>
      <th>BOOKINGS DEADLINE</th>
      <th>SEATS</th>
      <th>STATE</th>
      <th>DATE</th>
    </tr>
  </thead>
  <tbody>
    <tr>
      <td>CENT@UNI</td>
      <td>Politecnico di Torino</td>
      <td>PIEMONTE</td>
      <td>TORINO</td>
      <td>06/01/2027</td>
      <td class="center">12</td>
      <td class="center"><span>AVAILABLE SEATS</span></td>
      <td>12/01/2027</td>
    </tr>
    <tr>
      <td>CENT@HOME</td>
      <td>Università di Padova</td>
      <td>VENETO</td>
      <td>PADOVA</td>
      <td>11/12/2026</td>
      <td class="center">5</td>
      <td class="center">AVAILABLE SEATS</td>
      <td>17/12/2026</td>
    </tr>
    <tr>
      <td>CENT@HOME</td>
      <td>Università di Firenze</td>
      <td>TOSCANA</td>
      <td>FIRENZE</td>
      <td>03/01/2027</td>
      <td class="center">7</td>
      <td class="center">AVAILABLE SEATS</td>
      <td>09/01/2027</td>
    </tr>
    <tr>
      <td>CENT@HOME</td>
      <td>Università di Verona</td>
      <td>VENETO</td>
      <td>VERONA</td>
      <td>04/01/2027</td>
      <td class="center">6</td>
      <td class="center">AVAILABLE SEATS</td>
      <td>10/01/2027</td>
    </tr>
    <tr>
      <td>CENT@HOME</td>
      <td>Sapienza Università di Roma</td>
      <td>LAZIO</td>
      <td>ROMA</td>
      <td>06/01/2027</td>
      <td class="center">---</td>
      <td class="center"><span title="seats are fully booked">NOT LONGER AVAILABLE</span></td>
      <td>12/01/2027</td>
    </tr>
    <tr>
      <td>CENT@HOME</td>
      <td>Politecnico di Milano</td>
      <td>LOMBARDIA</td>
      <td>MILANO</td>
      <td>06/01/2027</td>
      <td class="center">18</td>
      <td class="center"><span style="color:green">AVAILABLE SEATS</span></td>
      <td>12/01/2027</td>
    </tr>
    <tr>
      <td>CENT@HOME</td>
      <td>Università di Bologna</td>
      <td>EMILIA-ROMAGNA</td>
      <td>BOLOGNA</td>
      <td>15/01/2027</td>
      <td class="center">9</td>
      <td class="center">AVAILABLE SEATS</td>
      <td>21/01/2027</td>
    </tr>
    <tr>
      <td>CENT@HOME</td>
      <td>Università di Pisa</td>
      <td>TOSCANA</td>
      <td>PISA</td>
      <td>25/01/2027</td>
      <td class="center">---</td>
      <td class="center">NOT LONGER AVAILABLE</td>
      <td>31/01/2027</td>
    </tr>
    <tr>
      <td>CENT@HOME</td>
      <td>Università di Napoli</td>
      <td>CAMPANIA</td>
      <td>NAPOLI</td>
      <td>26/01/2027</td>
      <td class="center">20</td>
      <td class="center">AVAILABLE SEATS</td>
      <td>01/02/2027</td>
    </tr>
    <tr>
      <td>CENT@HOME</td>
      <td>Università di Torino</td>
      <td>PIEMONTE</td>
      <td>TORINO</td>
      <td>10/02/2027</td>
      <td class="center">15</td>
      <td class="center">AVAILABLE SEATS</td>
      <td>15/02/2027</td>
    </tr>
  <tbody>
</table>
</body>
</html>
`;

describe("dates utilities and 10/01/2027-31/01/2027 range", () => {
  it("parses DD/MM/YYYY to ISO 8601 without month/day ambiguity", () => {
    expect(parseDdmmyyyyToIso("10/01/2027")).toBe("2027-01-10");
    expect(parseDdmmyyyyToIso("12/01/2027")).toBe("2027-01-12");
    expect(parseDdmmyyyyToIso("06/01/2027")).toBe("2027-01-06");
    expect(parseDdmmyyyyToIso("31/02/2026")).toBeNull();
    expect(parseDdmmyyyyToIso("2026-01-12")).toBeNull();
    expect(formatIsoToDdmmyyyy("2027-01-10")).toBe("10/01/2027");
    expect(parseFlexibleInputDateToIso("10/01/2027")).toBe("2027-01-10");
    expect(parseFlexibleInputDateToIso("2027-01-31")).toBe("2027-01-31");
  });

  it("enforces inclusive 2027-01-10 through 2027-01-31 range strictly", () => {
    expect(isWithinMonitoredDateRange("2026-12-17")).toBe(false);
    expect(isWithinMonitoredDateRange("2027-01-09")).toBe(false);
    expect(isWithinMonitoredDateRange("2027-01-10")).toBe(true);
    expect(isWithinMonitoredDateRange("2027-01-11")).toBe(true);
    expect(isWithinMonitoredDateRange("2027-01-12")).toBe(true);
    expect(isWithinMonitoredDateRange("2027-01-21")).toBe(true);
    expect(isWithinMonitoredDateRange("2027-01-31")).toBe(true);
    expect(isWithinMonitoredDateRange("2027-02-01")).toBe(false);
    expect(isWithinMonitoredDateRange("2027-02-15")).toBe(false);
    expect(isWithinMonitoredDateRange("2028-01-15")).toBe(false);
  });
});

describe("CISIA calendar parser & 10/01/2027-31/01/2027 discovery", () => {
  it("extracts rows and tolerates CISIA unclosed <tbody> quirk", () => {
    const parsed = parseCisiaCalendarHtml(SAMPLE_HTML);
    expect(parsed.ok).toBe(true);
    if (!parsed.ok) return;

    expect(parsed.entries).toHaveLength(10);
    expect(parsed.entries[5]).toMatchObject({
      format: "CENT@HOME",
      university: "Politecnico di Milano",
      bookingDeadlineIso: "2027-01-06",
      seatsRaw: "18",
      seatsCount: 18,
      stateRaw: "AVAILABLE SEATS",
      availability: "AVAILABLE",
      dateIso: "2027-01-12",
    });
  });

  it("includes only 10/01/2027 through 31/01/2027 CENT@HOME dates and excludes before-Jan-10, February, and CENT@UNI", () => {
    const parsed = parseCisiaCalendarHtml(SAMPLE_HTML);
    const discovered = discoverUpcomingCentHomeDates(parsed, "2026-12-15");

    expect(discovered.ok).toBe(true);
    expect(discovered.dates.map((d) => d.dateIso)).toEqual([
      "2027-01-10",
      "2027-01-12",
      "2027-01-21",
      "2027-01-31",
    ]);

    expect(discovered.dates[0]).toMatchObject({
      dateIso: "2027-01-10",
      dateDisplay: "10/01/2027",
      status: "AVAILABLE",
      seatsSummary: "6",
      universities: ["Università di Verona"],
    });
    expect(discovered.dates[1]).toMatchObject({
      dateIso: "2027-01-12",
      dateDisplay: "12/01/2027",
      status: "AVAILABLE",
      seatsSummary: "18",
      universities: ["Sapienza Università di Roma", "Politecnico di Milano"],
    });
    expect(discovered.dates[2]).toMatchObject({
      dateIso: "2027-01-21",
      dateDisplay: "21/01/2027",
      status: "AVAILABLE",
      seatsSummary: "9",
    });
    expect(discovered.dates[3]).toMatchObject({
      dateIso: "2027-01-31",
      dateDisplay: "31/01/2027",
      status: "FULLY_BOOKED",
    });
  });

  it("ignores CENT@UNI and matches only CENT@HOME on DATE (not BOOKINGS DEADLINE)", () => {
    const htmlOnlyUniAvailable = `
      <table id="calendario">
        <thead>
          <tr><th>FORMAT</th><th>UNIVERSITY</th><th>REGION / FOREIGN COUNTRY</th><th>CITY</th><th>BOOKINGS DEADLINE</th><th>SEATS</th><th>STATE</th><th>DATE</th></tr>
        </thead>
        <tbody>
          <tr><td>CENT@UNI</td><td>Torino</td><td>PIEMONTE</td><td>TORINO</td><td>06/01/2027</td><td>5</td><td>AVAILABLE SEATS</td><td>12/01/2027</td></tr>
          <tr><td>CENT@HOME</td><td>Padova</td><td>VENETO</td><td>PADOVA</td><td>12/01/2027</td><td>---</td><td>NOT LONGER AVAILABLE</td><td>18/01/2027</td></tr>
        </tbody>
      </table>
    `;
    const parsed = parseCisiaCalendarHtml(htmlOnlyUniAvailable);
    const evaluated = evaluateTargetDateAvailability(parsed, "2027-01-12");
    expect(evaluated.status).toBe("NOT_LISTED");

    const discovered = discoverUpcomingCentHomeDates(parsed, "2026-12-15");
    expect(discovered.dates.map((d) => d.dateIso)).toEqual(["2027-01-18"]);
  });

  it("classifies unavailable and ambiguous states conservatively", () => {
    expect(classifyRowState("NOT LONGER AVAILABLE", null)).toBe("FULLY_BOOKED");
    expect(classifyRowState("FULLY BOOKED", 0)).toBe("FULLY_BOOKED");
    expect(classifyRowState("CLOSED BOOKINGS", null)).toBe("UNAVAILABLE");
    expect(classifyRowState("AVAILABLE SEATS", 0)).toBe("FULLY_BOOKED");
    expect(classifyRowState("AVAILABLE SEATS", 7)).toBe("AVAILABLE");
    expect(classifyRowState("AVAILABLE SOON", null)).toBe("UNKNOWN");
    expect(classifyRowState("NOT AVAILABLE YET", null)).toBe("UNAVAILABLE");
  });

  it("returns UNKNOWN / error when calendar HTML structure changes or challenge appears", () => {
    const changed = parseCisiaCalendarHtml("<html><body><div>Maintenance</div></body></html>");
    expect(changed.ok).toBe(false);
    expect(discoverUpcomingCentHomeDates(changed, "2026-12-15").ok).toBe(false);

    const challenge = parseCisiaCalendarHtml(
      "<html><title>Just a moment...</title><body>cf-challenge</body></html>"
    );
    expect(challenge.ok).toBe(false);
    expect(evaluateTargetDateAvailability(challenge, "2027-01-12").status).toBe("UNKNOWN");
  });

  it("discovers only 10/01/2027-31/01/2027 CENT@HOME dates from the real CISIA HTML snapshot if present", () => {
    const snapshotPath =
      "C:/Users/INDRAYUDH/.gemini/antigravity/brain/bbf8aa5e-abec-4e5e-be02-47d5a3cfe46c/scratch/calendar_sample.html";
    if (!existsSync(snapshotPath)) return;

    const html = readFileSync(snapshotPath, "utf8");
    const parsed = parseCisiaCalendarHtml(html);
    expect(parsed.ok).toBe(true);
    if (!parsed.ok) return;

    const discovered = discoverUpcomingCentHomeDates(parsed, "2026-12-15");
    expect(discovered.ok).toBe(true);
    expect(discovered.dates.map((d) => d.dateIso)).toEqual(["2027-01-12"]);
    expect(discovered.dates[0].status).toBe("FULLY_BOOKED");
  });
});
