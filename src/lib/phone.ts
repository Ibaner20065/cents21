const E164_RE = /^\+[1-9]\d{6,14}$/;
const TEN_DIGIT_INDIAN_RE = /^\d{10}$/;

/**
 * Normalizes a country dial code + national phone number into strict E.164 format.
 * Returns null if the resulting number is invalid.
 */
export function normalizeToE164(
  countryCode: string,
  nationalNumber: string
): string | null {
  const cleanNumber = nationalNumber.trim().replace(/[\s\-().]/g, "");
  if (!cleanNumber) return null;

  // If user pasted a full E.164 number directly into the phone input
  if (cleanNumber.startsWith("+")) {
    const digitsOnly = "+" + cleanNumber.slice(1).replace(/\D/g, "");
    return E164_RE.test(digitsOnly) ? digitsOnly : null;
  }

  const cleanCodeDigits = countryCode.replace(/\D/g, "");
  if (!cleanCodeDigits) return null;

  const cleanNationalDigits = cleanNumber.replace(/\D/g, "");
  if (!cleanNationalDigits) return null;

  const combined = `+${cleanCodeDigits}${cleanNationalDigits}`;
  return E164_RE.test(combined) ? combined : null;
}

/**
 * Formats an Indian phone number (E.164 +91XXXXXXXXXX, 91XXXXXXXXXX, 0XXXXXXXXXX, or XXXXXXXXXX)
 * into the 10-digit mobile string expected by Fast2SMS.
 * Returns null if the number is not a valid 10-digit Indian mobile number.
 */
export function formatPhoneForFast2Sms(phone: string): string | null {
  const trimmed = phone.trim().replace(/[\s\-().]/g, "");
  if (!trimmed) return null;

  if (trimmed.startsWith("+")) {
    if (!trimmed.startsWith("+91")) {
      return null;
    }
    const national = trimmed.slice(3);
    return TEN_DIGIT_INDIAN_RE.test(national) ? national : null;
  }

  const digits = trimmed.replace(/\D/g, "");
  if (TEN_DIGIT_INDIAN_RE.test(digits)) {
    return digits;
  }
  if (digits.length === 12 && digits.startsWith("91")) {
    const national = digits.slice(2);
    return TEN_DIGIT_INDIAN_RE.test(national) ? national : null;
  }
  if (digits.length === 11 && digits.startsWith("0")) {
    const national = digits.slice(1);
    return TEN_DIGIT_INDIAN_RE.test(national) ? national : null;
  }

  return null;
}

export function maskPhoneNumber(e164: string): string {
  if (e164.length <= 6) return "***";
  return `${e164.slice(0, 4)}****${e164.slice(-2)}`;
}
