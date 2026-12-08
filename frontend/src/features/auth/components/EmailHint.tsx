import RuleList from "./RuleList";
import { isValidEmail } from "../utils/passwordRules";

/** Says what is wrong with an email, and only then: after the field was left with something that isn't an address. */
export default function EmailHint({ email, left }: { email: string; left: boolean }) {
  if (!left || !email || isValidEmail(email)) return null;
  return <RuleList label="Email" started rules={[{ id: "email", label: "Enter a valid email address", met: false }]} />;
}
