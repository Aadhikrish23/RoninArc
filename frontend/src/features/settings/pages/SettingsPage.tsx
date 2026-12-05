import {
  Box,
  Grid,
  Heading,
  Text,
  useColorModeValue,
  useDisclosure,
} from "@chakra-ui/react";
import { useEffect, useState } from "react";
import { useNavigate } from "react-router-dom";

import { useAuth } from "../../auth/context/AuthContext";

import ChangePasswordModal from "../components/ChangePasswordModal";
import LogoutAllDevicesModal from "../components/LogoutAllDevicesModal";
import DeleteAccountModal from "../components/DeleteAccountModal";

import AccountSection from "../components/AccountSection";
import AppearanceSection from "../components/AppearanceSection";
import SecuritySection from "../components/SecuritySection";
import DangerZoneSection from "../components/DangerZoneSection";
import SupportSection from "../components/SupportSection";

import ProviderSection from "../../providers/components/ProviderSection";
import EpicProviderCard from "../../providers/epic/components/EpicProviderCard";
import SteamProviderCard from "../../providers/steam/components/SteamProviderCard";

export default function SettingsPage() {
  const bg = useColorModeValue("gray.50", "gray.900");
  const mutedText = useColorModeValue("gray.600", "gray.400");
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
          <Heading size="lg">Settings</Heading>
          <Text mt={1.5} fontSize="sm" color={mutedText}>
            Your account, where your games come from, and this copy of RoninArc.
          </Text>
        </Box>

        {/* Cards in two columns; game sources spans both. About is the footer. */}
        <Grid templateColumns={{ base: "1fr", lg: "repeat(2, minmax(0, 1fr))" }} gap={4} alignItems="start">
          <AccountSection name={username} email={user?.email} onLogout={handleLogout} />
          <AppearanceSection />

          <Box gridColumn={{ lg: "1 / -1" }}>
            <ProviderSection title="Game sources" description="Import the games you own. Resync to pick up new purchases.">
              <SteamProviderCard />
              <EpicProviderCard />
            </ProviderSection>
          </Box>

          <SecuritySection
            onChangePassword={() => setPasswordOpen(true)}
            onLogoutAllDevices={() => setLogoutAllOpen(true)}
          />
          <DangerZoneSection onDeleteAccount={deleteModal.onOpen} />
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
