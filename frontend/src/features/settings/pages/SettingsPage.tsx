import {
  Box,
  Grid,
  Heading,
  useColorModeValue,
  useDisclosure,
} from "@chakra-ui/react";
import { useEffect, useState } from "react";
import { useNavigate } from "../../../shared/runtime/router";

import { useAuth } from "../../auth/context/AuthContext";

import ChangePasswordModal from "../components/ChangePasswordModal";
import LogoutAllDevicesModal from "../components/LogoutAllDevicesModal";
import DeleteAccountModal from "../components/DeleteAccountModal";

import AccountSection from "../components/AccountSection";
import AppearanceSection from "../components/AppearanceSection";
import SecuritySection from "../components/SecuritySection";
import DangerZoneSection from "../components/DangerZoneSection";
import SupportSection from "../components/SupportSection";
import { SettingsNote, SettingsSection } from "../components/SettingsLayout";
import { host } from "../../../shared/runtime/host";

import ProviderSection from "../../providers/components/ProviderSection";
import EpicProviderCard from "../../providers/epic/components/EpicProviderCard";
import SteamProviderCard from "../../providers/steam/components/SteamProviderCard";

export default function SettingsPage() {
  const bg = useColorModeValue("gray.50", "gray.900");
  const navigate = useNavigate();
  const { logout, user } = useAuth();

  const [username, setUsername] = useState("Unknown User");
  const [isPasswordOpen, setPasswordOpen] = useState(false);
  const [isLogoutAllOpen, setLogoutAllOpen] = useState(false);
  const deleteModal = useDisclosure();

  useEffect(() => {
    setUsername(user?.name ?? "Ronin");
  }, [user]);

  const handleLogout = async () => {
    await logout();
    navigate("/login");
  };

  return (
    <Box minH="100vh" bg={bg}>
      <Box maxW="1080px" mx="auto" px={6} pt={8} pb={24}>
        <Box mb={7}>
          <Heading as="h1" size="lg">Settings</Heading>
        </Box>

        {/* Cards in two columns; game sources spans both. About is the footer. */}
        <Grid templateColumns={{ base: "1fr", lg: "repeat(2, minmax(0, 1fr))" }} gap={4} alignItems="start">
          {host.ownServer ? (
            <AccountSection name={username} email={user?.email} onLogout={handleLogout} />
          ) : (
            <SettingsSection id="account" title="Account">
              <SettingsNote>
                Your RoninArc name and Log out are in the account menu at the top. To change or reset your password, open Hina.
              </SettingsNote>
            </SettingsSection>
          )}
          <AppearanceSection />

          <Box gridColumn={{ lg: "1 / -1" }}>
            <ProviderSection
              title="Game sources"
              description={host.storeConnect ? undefined : "Connecting a store needs the RoninArc desktop sign-in window, so it isn't available here. A store already linked to this library can be resynced; if you disconnect it, you can't connect it again from here."}
            >
              <SteamProviderCard />
              <EpicProviderCard />
            </ProviderSection>
          </Box>

          {host.ownServer && (
            <>
              <SecuritySection
                onChangePassword={() => setPasswordOpen(true)}
                onLogoutAllDevices={() => setLogoutAllOpen(true)}
              />
              <DangerZoneSection onDeleteAccount={deleteModal.onOpen} />
            </>
          )}
        </Grid>

        <SupportSection />
      </Box>

      {/* Modals */}
      <ChangePasswordModal
        isOpen={isPasswordOpen}
        onClose={() => setPasswordOpen(false)}
      />

      <LogoutAllDevicesModal
        isOpen={isLogoutAllOpen}
        onClose={() => setLogoutAllOpen(false)}
      />

      <DeleteAccountModal
        isOpen={deleteModal.isOpen}
        onClose={deleteModal.onClose}
      />
    </Box>
  );
}
