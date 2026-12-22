import {
  Avatar,
  Box,
  Button,
  ButtonGroup,
  Flex,
  Heading,
  HStack,
  Image,
  Menu,
  MenuButton,
  MenuDivider,
  MenuItem,
  MenuList,
  Text,
  useColorMode,
} from "@chakra-ui/react";
import { useRef, useState } from "react";
import { FiMoon, FiSettings, FiSun } from "react-icons/fi";
import { useLocation, useNavigate } from "../runtime/router";

import { useAuth } from "../../features/auth/context/AuthContext";
import EditNameModal from "../../features/auth/components/EditNameModal";
import GlobalSearch from "./GlobalSearch";
import { host } from "../runtime/host";

type Section = "home" | "library" | "dashboard";

function NavTab({ active, label, onClick }: { active: boolean; label: string; onClick: () => void }) {
  return (
    <Button
      variant="ghost"
      size="sm"
      px={{ base: 2, md: 3 }}
      fontWeight={active ? 700 : 500}
      color={active ? "ink" : "ink.mute"}
      borderRadius="md"
      position="relative"
      aria-current={active ? "page" : undefined}
      _hover={{ color: "ink", bg: "hover" }}
      _after={active ? { content: '""', position: "absolute", left: 3, right: 3, bottom: "-9px", height: "2px", bg: "#d62a26" } : undefined}
      onClick={onClick}
    >
      {label}
    </Button>
  );
}

/** Home, Library and Dashboard in the bar; search in the middle; Theme, Settings and Log out under the profile. */
function Navbar() {
  const navigate = useNavigate();
  const { pathname } = useLocation();
  const { user, logout } = useAuth();
  const { colorMode, setColorMode } = useColorMode();
  const [editingName, setEditingName] = useState(false);
  const displayName = user?.name || "Player";
  // The dialog opens from a menu item that is gone when it closes; without this, focus lands on the logo.
  const accountButton = useRef<HTMLButtonElement>(null);

  const section: Section | null = pathname === "/" ? "home"
    : pathname.startsWith("/dashboard") ? "dashboard"
    : pathname.startsWith("/settings") || pathname.startsWith("/ai") ? null
    : "library";

  return (
    <Box as="header" borderBottomWidth="1px" borderColor="line" py={{ base: 2, md: 3 }} bg="surface" position="sticky" top={0} zIndex={10}>
      <Flex align="center" wrap="wrap" rowGap={2} gap={{ base: 2, md: 6 }} maxW="1400px" mx="auto" px={{ base: 3, md: 6 }}>
        <Heading as="button" size={{ base: "sm", md: "md" }} letterSpacing="-0.02em" cursor="pointer" aria-label="RoninArc home" onClick={() => navigate("/")} flexShrink={0} color="ink">
          <HStack spacing={2}>
            <Image src={host.asset("logo-mark.png")} alt="" boxSize={{ base: "28px", md: "34px" }} borderRadius="full" />
            <span>RoninArc</span>
          </HStack>
        </Heading>

        <HStack as="nav" aria-label="Main" spacing={{ base: 0, md: 1 }} flexShrink={0}>
          <NavTab active={section === "home"} label="Home" onClick={() => navigate("/")} />
          <NavTab active={section === "library"} label="Library" onClick={() => navigate("/library", { state: { libraryHome: Date.now() } })} />
          <NavTab active={section === "dashboard"} label="Dashboard" onClick={() => navigate("/dashboard")} />
        </HStack>

        <Box flex={{ base: "1 1 100%", md: 1 }} order={{ base: 5, md: 0 }} maxW={{ base: "none", md: "560px" }} mx="auto">
          <GlobalSearch />
        </Box>

        <Menu placement="bottom-end">
          <MenuButton as={Button} ref={accountButton} variant="ghost" size="sm" ml="auto" px={2} color="ink" aria-label={host.ownServer ? "Account menu" : "Settings menu"} _hover={{ bg: "hover" }} _active={{ bg: "hover" }}>
            {host.ownServer ? (
              <HStack spacing={2}>
                <Avatar size="xs" name={displayName} bg="#d62a26" color="white" />
                <Text fontSize="sm" display={{ base: "none", md: "block" }}>{displayName}</Text>
              </HStack>
            ) : (
              <FiSettings />
            )}
          </MenuButton>
          <MenuList bg="surface" borderColor="line" minW="230px" py={2} shadow="xl">
            {host.ownServer && (
              <>
                <Box px={4} pb={2}>
                  <Text fontSize="sm" fontWeight={700} noOfLines={1}>{displayName}</Text>
                  {user?.email && <Text fontSize="xs" color="ink.mute" noOfLines={1}>{user.email}</Text>}
                </Box>
                <MenuDivider borderColor="line" />
              </>
            )}
            <Box px={4} py={2} role="group" aria-label="Theme">
              <Text fontSize="11px" fontWeight={700} letterSpacing="0.12em" textTransform="uppercase" color="ink.mute" mb={2}>Theme</Text>
              <ButtonGroup isAttached size="sm" w="full" variant="outline">
                <Button flex={1} leftIcon={<FiMoon />} aria-pressed={colorMode === "dark"} bg={colorMode === "dark" ? "#d62a26" : "transparent"} color={colorMode === "dark" ? "white" : "ink"} borderColor={colorMode === "dark" ? "#d62a26" : "line"} _hover={{ bg: colorMode === "dark" ? "#f04540" : "hover" }} onClick={() => setColorMode("dark")}>
                  Dark
                </Button>
                <Button flex={1} leftIcon={<FiSun />} aria-pressed={colorMode === "light"} bg={colorMode === "light" ? "#d62a26" : "transparent"} color={colorMode === "light" ? "white" : "ink"} borderColor={colorMode === "light" ? "#d62a26" : "line"} _hover={{ bg: colorMode === "light" ? "#f04540" : "hover" }} onClick={() => setColorMode("light")}>
                  Light
                </Button>
              </ButtonGroup>
            </Box>
            <MenuDivider borderColor="line" />
            {host.ownServer && <MenuItem bg="transparent" _hover={{ bg: "hover" }} onClick={() => setEditingName(true)}>Edit name</MenuItem>}
            <MenuItem bg="transparent" _hover={{ bg: "hover" }} onClick={() => navigate("/settings")}>Settings</MenuItem>
            {host.ownServer && <MenuItem bg="transparent" _hover={{ bg: "hover" }} onClick={() => void logout()}>Log out</MenuItem>}
          </MenuList>
        </Menu>
      </Flex>
      {editingName && <EditNameModal isOpen onClose={() => setEditingName(false)} finalFocusRef={accountButton} />}
    </Box>
  );
}

export default Navbar;
