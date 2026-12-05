import { useEffect, useState } from "react";
import { Text } from "@chakra-ui/react";

import { SettingsNote, SettingsPanel, SettingsRow, SettingsSection } from "./SettingsLayout";

/** Version and data credit. Updates and crash reports run by themselves (UpdateGate, Sentry). */
export default function SupportSection() {
  const api = typeof window !== "undefined" ? window.electronAPI : undefined;
  const [version, setVersion] = useState<string | null>(null);

  useEffect(() => {
    api?.getAppInfo?.().then((info) => setVersion(info.version)).catch(() => {});
  }, [api]);

  const credit = (
    <SettingsNote>
      Game data from{" "}
      <Text as="a" href="https://www.igdb.com" target="_blank" rel="noreferrer" textDecoration="underline" textUnderlineOffset="3px">
        IGDB.com
      </Text>
      .
    </SettingsNote>
  );

  return (
    <SettingsSection id="about" title="About">
      <SettingsPanel>
        {version && <SettingsRow label={`RoninArc ${version}`} detail="Updates install themselves. If RoninArc crashes, a report with no passwords, emails or game data is sent automatically so it can be fixed." />}
        {credit}
      </SettingsPanel>
    </SettingsSection>
  );
}
