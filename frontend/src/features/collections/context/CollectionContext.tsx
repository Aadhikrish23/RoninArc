/* eslint-disable react-refresh/only-export-components */
import {
  createContext,
  useContext,
  useState,
  useCallback,
  useEffect,
  useRef,
  type ReactNode,
} from "react";

import { useToast } from "@chakra-ui/react";

import collectionApi from "../api/collectionApi";
import { useAuth } from "../../auth/context/AuthContext";
import type { Collection } from "../types/collection";
import { eventBus } from "../../../shared/events/EventBus";

interface CollectionContextType {
  collections: Collection[];
  loading: boolean;

  fetchCollections: () => Promise<void>;

  createCollection: (
    name: string,
    description?: string
  ) => Promise<Collection>;

  deleteCollection: (
    collectionId: string
  ) => Promise<void>;

  addGameToCollection: (
    collectionId: string,
    gameId: string,
    options?: { silent?: boolean }
  ) => Promise<void>;

  removeGameFromCollection: (
    collectionId: string,
    gameId: string
  ) => Promise<void>;

  removeGameEverywhere: (
    gameId: string
  ) => void;
  updateCollection(
  collectionId: string,
  name: string,
  description?: string,
): Promise<Collection>;
}

const CollectionContext =
  createContext<CollectionContextType | undefined>(
    undefined
  );

export function CollectionProvider({
  children,
}: {
  children: ReactNode;
}) {
  const toast = useToast();
  const { isAuthenticated } = useAuth();

  const [collections, setCollections] =
    useState<Collection[]>([]);

  const [loading, setLoading] =
    useState(false);

  // Only the first load says "loading"; a reload after that (the window reloads when a sync brings changes) updates the list in place.
  const hasLoadedRef = useRef(false);

  // Signing out empties the list, so the next account never sees this one's collections (and its first load shows "loading" again).
  useEffect(() => {
    if (!isAuthenticated) {
      hasLoadedRef.current = false;
      setCollections([]);
    }
  }, [isAuthenticated]);
 const fetchCollections = useCallback(async () => {
    try {
      if (!hasLoadedRef.current) setLoading(true);

      const data = await collectionApi.getCollections();

      setCollections(data);
      hasLoadedRef.current = true;
    } finally {
      setLoading(false);
    }
}, []);

  useEffect(() => {
    const unsubscribe = eventBus.subscribe("collection.updated", () => {
      fetchCollections().catch(() => undefined); // keeps the list on screen when the reload fails
    });
    return unsubscribe;
  }, [fetchCollections]);

  const createCollection = async (
    name: string,
    description?: string
  ) => {
    const created =
      await collectionApi.createCollection(
        name,
        description
      );

    setCollections((prev) => [
      created,
      ...prev,
    ]);

    toast({
      title: "Collection Created",
      status: "success",
      duration: 2000,
      isClosable: true,
    });
    return created;
  };

  const deleteCollection = async (
    collectionId: string
  ) => {
    await collectionApi.deleteCollection(
      collectionId
    );

    setCollections((prev) =>
      prev.filter(
        (c) => c._id !== collectionId
      )
    );

    toast({
      title: "Collection Deleted",
      status: "success",
      duration: 2000,
      isClosable: true,
    });
  };

  const addGameToCollection =
    async (
      collectionId: string,
      gameId: string,
      options: { silent?: boolean } = {}
    ) => {
      const updated =
        await collectionApi.addGameToCollection(
          collectionId,
          gameId
        );

      setCollections((prev) =>
        prev.map((collection) =>
          collection._id === collectionId
            ? updated
            : collection
        )
      );

      if (!options.silent) {
        toast({
          title: updated?.name ? `Added to ${updated.name}` : "Game Added",
          status: "success",
          duration: 2000,
          isClosable: true,
        });
      }
    };

  const removeGameFromCollection =
    async (
      collectionId: string,
      gameId: string
    ) => {
      const updated =
        await collectionApi.removeGameFromCollection(
          collectionId,
          gameId
        );

      setCollections((prev) =>
        prev.map((collection) =>
          collection._id === collectionId
            ? updated
            : collection
        )
      );

      toast({
        title: "Game Removed",
        status: "success",
        duration: 2000,
        isClosable: true,
      });
    };

  const removeGameEverywhere = (
    gameId: string
  ) => {
    setCollections((prev) =>
      prev.map((collection) => ({
        ...collection,
        gameIds: collection.gameIds.filter(
          (game) => game._id !== gameId
        ),
      }))
    );
  };
  const updateCollection = async (
  collectionId: string,
  name: string,
  description?: string,
) => {
  const updated =
    await collectionApi.updateCollection(
      collectionId,
      name,
      description,
    );

  setCollections((prev) =>
    prev.map((collection) =>
      collection._id === collectionId
        ? updated
        : collection,
    ),
  );

  toast({
    title: "Collection Updated",
    status: "success",
    duration: 2000,
    isClosable: true,
  });
  return updated
};


  return (
    <CollectionContext.Provider
      value={{
        collections,
        loading,

        fetchCollections,

        createCollection,

        deleteCollection,

        addGameToCollection,

        removeGameFromCollection,

        removeGameEverywhere,updateCollection
      }}
    >
      {children}
    </CollectionContext.Provider>
  );
}

export function useCollection() {
  const context =
    useContext(CollectionContext);

  if (!context) {
    throw new Error(
      "useCollection must be used inside CollectionProvider"
    );
  }

  return context;
}