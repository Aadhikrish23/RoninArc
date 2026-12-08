import { createContext, useContext } from "react";
import { useColorScheme } from "react-native";

/** Pins a part of the screen to one scheme: sign-in is always dark, like the desktop's login. */
const SchemeOverride = createContext<"light" | "dark" | null>(null);
export const ForceScheme = SchemeOverride.Provider;

function useScheme() {
  const system = useColorScheme();
  return useContext(SchemeOverride) ?? system;
}

/** The desktop app's palette: warm charcoal, and the logo's red as the one accent. */
const palette = {
  light: {
    bg: "#F6F5F2",
    card: "#FFFFFF",
    cardAlt: "#EBE9E4",
    border: "#D9D6CF",
    text: "#262628",
    muted: "#4F4D49",
    faint: "#6E6B65",
    accent: "#C82A26",
    accentSoft: "#FAD0CF",
    onAccent: "#FFFFFF",
    // The solid button and the active nav pill.
    accentFill: "#C82A26",
    onAccentFill: "#FFFFFF",
    dangerSoft: "#FFF5F5", // red.50, the desktop's Danger zone panel
    progress: "#38A169", // green.500, the desktop's backlog bar
    danger: "#C53030",
    success: "#2F855A",
    warning: "#B7791F",
  },
  dark: {
    bg: "#1B1B1C",
    card: "#262628",
    cardAlt: "#3A3A3C",
    border: "#3A3A3C",
    text: "#F6F5F2",
    muted: "#BCB8AF",
    faint: "#928E86",
    accent: "#EE504B",
    accentSoft: "#4F1211",
    onAccent: "#FFFFFF",
    accentFill: "#E5322D",
    onAccentFill: "#FFFFFF",
    dangerSoft: "#2D1B1F",
    progress: "#68D391",
    danger: "#FC8181",
    success: "#68D391",
    warning: "#F6AD55",
  },
} as const;

export type Colors = { [K in keyof (typeof palette)["dark"]]: string };

export function useColors(): Colors {
  return useScheme() === "light" ? palette.light : palette.dark;
}

export const space = { xs: 4, sm: 8, md: 12, lg: 16, xl: 24, xxl: 32 } as const;
// Chakra radii as the desktop uses them: md (buttons, inputs) 6, lg 8, xl (cards) 12.
export const radius = { sm: 6, md: 8, lg: 12, pill: 999 } as const;

/** Chakra's "sm" shadow, which every desktop card carries. */
export const cardShadow = {
  shadowColor: "#000",
  shadowOpacity: 0.06,
  shadowRadius: 3,
  shadowOffset: { width: 0, height: 1 },
  elevation: 1,
} as const;
export const font = { xs: 12, sm: 14, md: 16, lg: 18, xl: 22, xxl: 28 } as const;

export type ProgressStatus = "plan" | "playing" | "paused" | "completed" | "dropped";

// `ring` is the desktop card badge's border: the status colour at Chakra's .300 step.
export const STATUS: Record<ProgressStatus, { label: string; light: string; dark: string; ring: string }> = {
  plan: { label: "Plan to Play", light: "#B7791F", dark: "#F6E05E", ring: "#F6E05E" },
  playing: { label: "Playing", light: "#C82A26", dark: "#F1706C", ring: "#F1706C" },
  paused: { label: "Paused", light: "#C05621", dark: "#F6AD55", ring: "#F6AD55" },
  completed: { label: "Completed", light: "#2F855A", dark: "#68D391", ring: "#68D391" },
  dropped: { label: "Dropped", light: "#C53030", dark: "#FC8181", ring: "#FC8181" },
};

export const STATUS_ORDER: ProgressStatus[] = ["playing", "paused", "plan", "completed", "dropped"];

export function useStatusColor(status: string): string {
  const scheme = useScheme();
  const s = STATUS[status as ProgressStatus] ?? STATUS.plan;
  return scheme === "light" ? s.light : s.dark;
}
