import { useEffect, useState } from "react";
import { Box, Text, useColorModeValue } from "@chakra-ui/react";
import { host } from "../../../shared/runtime/host";

/** The page footer: version and data credit. Updates and crash reports run by themselves (UpdateGate, Sentry). */
export default function SupportSection() {
  const api = typeof window !== "undefined" ? window.electronAPI : undefined;
  const [version, setVersion] = useState<string | null>(null);
  const muted = useColorModeValue("gray.600", "gray.400");

  useEffect(() => {
    api?.getAppInfo?.().then((info) => setVersion(info.version)).catch(() => {});
  }, [api]);

  return (
    <Box as="footer" id="about" mt={10} pt={5} borderTopWidth="1px" borderColor={useColorModeValue("gray.200", "whiteAlpha.100")} fontSize="13px" color={muted} textAlign="center">
      {version && (
        <Text>
          <Text as="span" fontWeight="semibold">{`RoninArc ${version}`}</Text>
          {" · Updates install themselves. If RoninArc crashes, a report with no passwords, emails or game data is sent automatically so it can be fixed."}
        </Text>
      )}
      <Text mt={version ? 1 : 0}>
        Game data from{" "}
        <Text as="a" href="https://www.igdb.com" target="_blank" rel="noreferrer" textDecoration="underline" textUnderlineOffset="3px">
          IGDB.com
        </Text>
        .
      </Text>
      {host.ownServer && (
        <Text mt={1}>
          Your library is stored with PostgreSQL (PostgreSQL License). Its license texts are in the licenses folder inside the app's postgres-bin folder.
        </Text>
      )}
    </Box>
  );
}
