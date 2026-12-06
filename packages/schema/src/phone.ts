/** Dial codes by ISO 3166 country code, for the countries phone questions can offer. */
export const COUNTRY_DIAL: Readonly<Record<string, string>> = {
  AT: "43", AU: "61", BE: "32", BG: "359", BR: "55", CA: "1", CH: "41", CL: "56", CN: "86", CO: "57",
  CY: "357", CZ: "420", DE: "49", DK: "45", EE: "372", EG: "20", ES: "34", FI: "358", FR: "33", GB: "44",
  GR: "30", HR: "385", HU: "36", IE: "353", IL: "972", IN: "91", IS: "354", IT: "39", JP: "81", KR: "82",
  LT: "370", LU: "352", LV: "371", MA: "212", MK: "389", MT: "356", MX: "52", NL: "31", NO: "47", NZ: "64",
  PL: "48", PT: "351", RO: "40", RS: "381", RU: "7", SE: "46", SG: "65", SI: "386", SK: "421", TR: "90",
  UA: "380", US: "1", ZA: "27",
};

/** A stored phone number: `+`, then 7 to 15 digits, the first not 0. */
export const PHONE_PATTERN = /^\+[1-9]\d{6,14}$/;

/**
 * What the respondent typed as a stored number. With a dial code (a country was picked) the text is the national
 * number, and its leading zero is dropped; without one it must start with `+` or `00`. Spaces, dashes, dots and
 * brackets are ignored. The result may still be invalid: check it with `PHONE_PATTERN`.
 */
export function normalizePhone(text: string, dial?: string): string {
  let digits = text.replace(/[\s().-]/g, "");
  if (digits.startsWith("00")) digits = `+${digits.slice(2)}`;
  if (digits.startsWith("+")) return `+${digits.slice(1).replace(/\D/g, "")}`;
  if (!dial) return digits;
  const national = digits.replace(/\D/g, "").replace(/^0+/, "");
  return national ? `+${dial}${national}` : "";
}
