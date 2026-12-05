/** The rules a password and an email must meet, shown live while typing (the server enforces the same). */
export const MIN_PASSWORD_LENGTH = 8;

export interface Rule {
  id: string;
  label: string;
  met: boolean;
}

export const isValidEmail = (email: string) => /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email.trim());

/** Passwords are used exactly as typed (not trimmed), so only length and "not just spaces" matter. */
export function passwordRules(password: string): Rule[] {
  return [
    { id: "length", label: `At least ${MIN_PASSWORD_LENGTH} characters`, met: password.length >= MIN_PASSWORD_LENGTH },
    { id: "not-blank", label: "Not just spaces", met: password.length === 0 || password.trim().length > 0 },
  ];
}

export const passwordOk = (password: string) => passwordRules(password).every((rule) => rule.met) && password.length > 0;

export const matchRule = (password: string, confirm: string): Rule => ({
  id: "match",
  label: "Passwords match",
  met: confirm.length > 0 && password === confirm,
});
