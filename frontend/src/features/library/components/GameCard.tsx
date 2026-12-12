import { canLaunchGames } from "../../../shared/utils/runtime";
import {
  Box,
  HStack,
  VStack,
  Text,
  Badge,
  Button,
  useColorModeValue,
  Menu,
  MenuButton,
  MenuList,
  MenuItem,
  Image,
  VisuallyHidden,
} from "@chakra-ui/react";

import { FiPlay } from "react-icons/fi";
import type { Game, Status } from "../types/library";
import { useNavigate } from "react-router-dom";
import { PROVIDER_CONFIGS } from "../../providers/constants/providers";
import type { ProviderId } from "../../providers/types/provider";
import { memo, useState } from "react";
import { PLACEHOLDER_IMAGE } from "../../../shared/utils/placeholderImage";
import RatingText from "../../../shared/components/RatingText";
import { coverImage } from "../../../shared/utils/placeholderImage";
import { getGamePages } from "../utils/launch";
import { GamePageButtons } from "./GamePageButton";

interface GameCardProps {
  game: Game;
  isHighlighted?: boolean;

  onLaunch: (game: Game) => void;

  onStatusChange: (id: string, status: Status) => void;
  isRunning?: boolean;
  /** An extra action at the bottom of the card ("Remove from collection" on a collection page). */
  footer?: React.ReactNode;
}

const STATUS_COLOR = {
  none: "gray",
  plan: "yellow",
  playing: "purple",
  paused: "orange",
  completed: "green",
  dropped: "red",
};

const STATUS_LABEL = {
  none: "No status",
  plan: "Plan to Play",
  playing: "Playing",
  paused: "Paused",
  completed: "Completed",
  dropped: "Dropped",
};

function GameCard({
  game,
  onLaunch,
  isHighlighted,
  onStatusChange,
  isRunning,
  footer,
}: GameCardProps) {
  const cardBg = useColorModeValue("white", "gray.800");
  const subtleBorder = useColorModeValue("gray.200", "gray.700");
  const mutedText = useColorModeValue("gray.600", "gray.400");
  // Behind the cover while it loads, so the dark gradient never sits on a white card.
  const coverBg = useColorModeValue("gray.200", "gray.700");
  const navigate = useNavigate();

  const isProviderGame =
    game.providers && Object.keys(game.providers).length > 0;
  const isInstalled =
    isProviderGame &&
    Object.values(game.providers || {}).some((p) => p.installed === true);
  const gamePages = getGamePages(game);

  const handleCardClick = () => {
    const detailId = game.igdbId ? String(game.igdbId) : game._id;
    navigate(`/library/game/${detailId}`);
  };
  const [loaded, setLoaded] = useState(false);

  return (
    <Box
      borderWidth="1px"
      borderRadius="xl"
      overflow="hidden"
      bg={cardBg}
      borderColor={isHighlighted ? "purple.400" : subtleBorder}
      boxShadow={isHighlighted ? "0 0 20px rgba(159,122,234,.5)" : "sm"}
      transition="all .25s ease"
      cursor="pointer"
      _hover={{
        transform: "translateY(-4px)",
        borderColor: "purple.400",
        boxShadow: "xl",
      }}
      onClick={handleCardClick}
      role="group"
      aria-label={game.title}
      tabIndex={0}
      onKeyDown={(e) => {
        // Enter opens it from the keyboard, like a click; keys inside the card's own controls don't.
        if (e.key === "Enter" && e.target === e.currentTarget) handleCardClick();
      }}
      _focusVisible={{ outline: "2px solid", outlineColor: "purple.400", outlineOffset: "2px" }}
    >
      {/* COVER */}
      <Box position="relative" bg={coverBg}>
        <Image
          src={coverImage(game.imageURL) || PLACEHOLDER_IMAGE}
          alt={game.title}
          h="240px"
          w="100%"
          objectFit="cover"
          loading="lazy"
          decoding="async"
          fallbackSrc={PLACEHOLDER_IMAGE}
          opacity={loaded ? 1 : 0}
          transition="opacity .3s"
          onLoad={() => setLoaded(true)}
          onError={() => setLoaded(true)}
        />

        <Box
          position="absolute"
          inset={0}
          bgGradient="linear(to-t, blackAlpha.900, transparent)"
        />

        {/* Provider badges, side by side */}
        <HStack position="absolute" top={3} left={3} spacing={1.5} zIndex={2}>
        {Object.keys(game.providers || {}).map((providerKey) => {
          const config = PROVIDER_CONFIGS[providerKey as ProviderId];
          if (!config) return null;

          const Icon = config.icon;
          // Two stores' names don't fit beside the status on a card: show their icons, keep the names for hover and screen readers.
          const iconOnly = Object.keys(game.providers || {}).length > 1;

          return (
            <Badge
              key={providerKey}
              title={config.name}
              borderRadius="full"
              px={iconOnly ? 1.5 : 3}
              py={1}
              display="flex"
              alignItems="center"
              gap={1.5}
              zIndex={2}
              bg="blackAlpha.700"
              backdropFilter="blur(8px)"
              color="white"
              border="1px solid"
              borderColor={`${config.colorScheme}.300`}
            >
              <Icon size={iconOnly ? 14 : 12} color="currentColor" />

              {iconOnly ? (
                <VisuallyHidden>{config.name}</VisuallyHidden>
              ) : (
                <Text fontSize="xs" fontWeight="700">
                  {config.name}
                </Text>
              )}
            </Badge>
          );
        })}
        </HStack>

        {/* Status */}
        <Menu>
          <Box
            position="absolute"
            top={3}
            right={3}
            zIndex={2}
            onClick={(e) => e.stopPropagation()}
          >
            <MenuButton
              as={Button}
              size="xs"
              borderRadius="full"
              bg="blackAlpha.700"
              backdropFilter="blur(12px)"
              color="white"
              border="1px solid"
              borderColor={`${STATUS_COLOR[game.progressStatus || "none"]}.300`}
              _hover={{
                bg: "blackAlpha.800",
              }}
            >
              {STATUS_LABEL[game.progressStatus || "none"]}
            </MenuButton>

            <MenuList>
              <MenuItem onClick={() => onStatusChange(game._id, "none")}>
                No status
              </MenuItem>

              <MenuItem onClick={() => onStatusChange(game._id, "plan")}>
                Plan to Play
              </MenuItem>

              <MenuItem onClick={() => onStatusChange(game._id, "playing")}>
                Playing
              </MenuItem>

              <MenuItem onClick={() => onStatusChange(game._id, "paused")}>
                Paused
              </MenuItem>

              <MenuItem onClick={() => onStatusChange(game._id, "completed")}>
                Completed
              </MenuItem>

              <MenuItem onClick={() => onStatusChange(game._id, "dropped")}>
                Dropped
              </MenuItem>
            </MenuList>
          </Box>
        </Menu>
      </Box>

      {/* Bottom */}
      <VStack align="stretch" spacing={4} p={4}>
        <Box minH={canLaunchGames() ? "76px" : "56px"}>
          <Text fontWeight="bold" fontSize="lg" noOfLines={2}>
            {game.title}
          </Text>
          {game.tags?.length > 0 && (
            <Text fontSize="xs" color={mutedText} noOfLines={1} mb={1}>
              {game.tags.slice(0, 3).join(", ")}
            </Text>
          )}
          {typeof game.rating === "number" && (
            <RatingText fontSize="sm" fontWeight="semibold" aria-label={`Your rating: ${game.rating} out of 10`}>
              {game.rating}/10
            </RatingText>
          )}
        </Box>

        {canLaunchGames() && (gamePages.length ? (
          <GamePageButtons pages={gamePages} />
        ) : (
          <Button
            colorScheme={
              isRunning
                ? "green"
                : isProviderGame && !isInstalled
                  ? "gray"
                  : "purple"
            }
            leftIcon={<FiPlay />}
            isDisabled={isRunning || (isProviderGame && !isInstalled)}
            onClick={(e) => {
              e.stopPropagation();
              onLaunch(game);
            }}
          >
            {isRunning
              ? "Running"
              : isProviderGame && !isInstalled
                ? "Not installed"
                : "Launch"}
          </Button>
        ))}
        {footer}
      </VStack>
    </Box>
  );
}

export default memo(GameCard);
