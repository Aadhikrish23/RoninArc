import { List, ListItem, Text } from "@chakra-ui/react";
import { CheckIcon, CloseIcon } from "@chakra-ui/icons";

import type { Rule } from "../utils/passwordRules";

/**
 * A live checklist under a field: grey until the person starts typing, then each rule turns
 * red (not met yet) or green (met). The colour is never the only signal: each line also has an
 * icon and a screen-reader word.
 */
export default function RuleList({ rules, started, label }: { rules: Rule[]; started: boolean; label: string }) {
  return (
    <List mt={2} spacing={1} aria-label={label} aria-live="polite">
      {rules.map((rule) => {
        const color = !started ? "gray.400" : rule.met ? "green.300" : "red.300";
        return (
          <ListItem key={rule.id} display="flex" alignItems="center" gap={2} color={color} fontSize="sm" data-met={started ? String(rule.met) : "idle"}>
            {started && (rule.met ? <CheckIcon boxSize={3} aria-hidden /> : <CloseIcon boxSize={2.5} aria-hidden />)}
            {!started && <Text as="span" aria-hidden w={3} textAlign="center">•</Text>}
            <Text as="span">{rule.label}</Text>
            {started && <Text as="span" srOnly>{rule.met ? "(met)" : "(not met yet)"}</Text>}
          </ListItem>
        );
      })}
    </List>
  );
}
