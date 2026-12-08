import RuleList from "./RuleList";
import type { Rule } from "../utils/passwordRules";

/** Like EmailHint: only what is wrong, and only after the field was left that way. */
export default function PasswordHint({ label, value, left, rules }: { label: string; value: string; left: boolean; rules: Rule[] }) {
  const failed = rules.filter((rule) => !rule.met);
  if (!left || !value || !failed.length) return null;
  return <RuleList label={label} started rules={failed} />;
}
