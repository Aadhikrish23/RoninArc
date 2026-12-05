import { SimpleGrid } from "@chakra-ui/react";
import { SettingsSection } from "../../settings/components/SettingsLayout";

interface Props {
  title?: string;
  description?: string;
  children: React.ReactNode;
}

export default function ProviderSection({ title = "Game sources", description, children }: Props) {
  return (
    <SettingsSection id="sources" title={title} description={description}>
      <SimpleGrid columns={{ base: 1, md: 2 }} spacing={3} pb={3}>
        {children}
      </SimpleGrid>
    </SettingsSection>
  );
}
