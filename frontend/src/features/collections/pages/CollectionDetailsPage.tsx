import { CollectionSkeleton } from "../../../shared/components/Skeletons";
import Crumbs from "../../../shared/components/Crumbs";
import {
  Box,
  Button,
  HStack,
  Text,
  Select,
  useToast,
} from "@chakra-ui/react";
import { ArrowBackIcon } from "@chakra-ui/icons";
import { getErrorMessage } from "../../../shared/utils/error";
import { useNavigate, useParams } from "../../../shared/runtime/router";
import { useState } from "react";

import CollectionHero from "../components/CollectionHero";
import CollectionGamesSection from "../components/CollectionGamesSection";
import { useCollectionDetails } from "../hooks/useCollectionDetails";
import { useLibrary } from "../../library/hooks/useLibrary";

import type { Status } from "../../library/types/library";
import { useCollection } from "../hooks/useCollections";
import { useLaunchGame } from "../../library/hooks/useLaunchGame";
import DeleteCollectionModal from "../components/DeleteCollectionModal";
import AddGamesModal from "../components/AddGamesModal";
import EditCollectionModal from "../components/EditCollectionModal";

export default function CollectionDetailsPage() {
  const { collectionId } = useParams();
  const navigate = useNavigate();

  const { updateStatus, games: libraryGames } = useLibrary();
  const { removeGameFromCollection, deleteCollection, updateCollection, addGameToCollection } =
    useCollection();
  const [addOpen, setAddOpen] = useState(false);

  const { launchGame, runningGames } = useLaunchGame();

  const [deleteOpen, setDeleteOpen] = useState(false);
  const toast = useToast();

  const {
    collection,
    loading,
    error,
    refreshCollection,
    replaceGame,
    replaceCollection,
  } = useCollectionDetails(collectionId);
  const [filter, setFilter] = useState("all");
  const [editOpen, setEditOpen] = useState(false);

  if (loading) return <CollectionSkeleton />;

  if (error || !collection) {
    return <Text>Collection not found.</Text>;
  }

  const filteredGames = collection.gameIds.filter((game) => {
    switch (filter) {
      case "installed":
        return (
          game.providers &&
          Object.values(game.providers).some((p) => p.installed)
        );

      case "completed":
        return game.progressStatus === "completed";

      case "playing":
        return game.progressStatus === "playing";

      case "plan":
        return game.progressStatus === "plan";
      case "paused":
      case "dropped":
        return game.progressStatus === filter;

      case "not-installed":
        return !(
          game.providers &&
          Object.values(game.providers).some((p) => p.installed)
        );

      default:
        return true;
    }
  });

  const handleStatusChange = async (id: string, status: Status) => {
    const updatedGame = await updateStatus(id, status);

    replaceGame(updatedGame);
  };
  const handleRemove = async (gameId: string) => {
    if (!collectionId) return;

    await removeGameFromCollection(collectionId, gameId);

    await refreshCollection();
  };

  const handleEdit = () => {
    setEditOpen(true);
  };

  const handleUpdateCollection = async (name: string, description?: string) => {
    try {
      const updated = await updateCollection(collection._id, name, description);
      replaceCollection(updated);
      setEditOpen(false);
    } catch (err) {
      toast({
        title: "Couldn't update collection",
        description: getErrorMessage(err),
        status: "error",
        duration: 4000,
        isClosable: true,
      });
      throw err;
    }
  };

  const handleDelete = async () => {
    await deleteCollection(collection._id);

    // toast({
    //   title: "Collection deleted",
    //   status: "success",
    // });

    navigate("/library");
  };

  return (
    <Box maxW="1400px" mx="auto" px={6} py={8}>
      <Crumbs items={[{ label: "Library", to: "/library" }, { label: collection.name }]} />
      <HStack mb={6}>
        <Button
          leftIcon={<ArrowBackIcon />}
          variant="ghost"
          onClick={() => navigate("/library")}
        >
          Back to library
        </Button>
      </HStack>

      <CollectionHero
        collection={collection}
        onEdit={handleEdit}
        onDelete={() => setDeleteOpen(true)}
      />

      <HStack mb={6} spacing={3}>
        <Button colorScheme="purple" onClick={() => setAddOpen(true)}>
          Add games
        </Button>
        <Select
          value={filter}
          onChange={(e) => setFilter(e.target.value)}
          maxW="220px"
        >
          <option value="all">All games</option>
          <option value="playing">Playing</option>
          <option value="plan">Plan to Play</option>
          <option value="paused">Paused</option>
          <option value="completed">Completed</option>
          <option value="dropped">Dropped</option>
          <option value="installed">Installed</option>
          <option value="not-installed">Not installed</option>
        </Select>
      </HStack>

      <CollectionGamesSection
        games={filteredGames}
        collectionId={collection._id}
        onLaunch={launchGame}
        onStatusChange={handleStatusChange}
        onRemove={handleRemove}
        runningGames={runningGames}
      />
      <AddGamesModal
        isOpen={addOpen}
        onClose={() => setAddOpen(false)}
        collectionName={collection.name}
        candidates={libraryGames.filter((g) => !collection.gameIds.some((c) => c._id === g._id))}
        onAdd={async (gameIds) => {
          for (const gameId of gameIds) await addGameToCollection(collection._id, gameId, { silent: true });
          await refreshCollection();
          toast({
            title: `Added ${gameIds.length} ${gameIds.length === 1 ? "game" : "games"} to ${collection.name}`,
            status: "success",
            duration: 2500,
          });
        }}
      />
      <DeleteCollectionModal
        isOpen={deleteOpen}
        collectionName={collection.name}
        onClose={() => setDeleteOpen(false)}
        onDelete={handleDelete}
      />
      <EditCollectionModal
        isOpen={editOpen}
        onClose={() => setEditOpen(false)}
        collection={collection}
        onSave={handleUpdateCollection}
      />
    </Box>
  );
}
