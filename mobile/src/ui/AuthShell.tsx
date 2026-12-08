import type { ReactNode } from "react";
import { ActivityIndicator, KeyboardAvoidingView, Platform, ScrollView, View } from "react-native";
import { SafeAreaView } from "react-native-safe-area-context";
import { ForceScheme, space } from "./theme";
import { T } from "./components";

/** The desktop's login colours, on the phone. Always dark, whatever the phone's theme. */
export function AuthShell({ title, children, footer }: { title: string; children: ReactNode; footer?: ReactNode }) {
  return (
    <ForceScheme value="dark">
      <View style={{ flex: 1, backgroundColor: "#131314" }}>
        <SafeAreaView style={{ flex: 1 }} edges={["top", "bottom"]}>
          <KeyboardAvoidingView style={{ flex: 1 }} behavior={Platform.OS === "ios" ? "padding" : undefined}>
            <ScrollView contentContainerStyle={{ flexGrow: 1, justifyContent: "center", padding: space.xl }} keyboardShouldPersistTaps="handled">
              <View
                style={{
                  backgroundColor: "#262628",
                  borderRadius: 12,
                  padding: space.xl,
                  gap: space.lg,
                  borderTopWidth: 3,
                  borderTopColor: "#E5322D",
                }}
              >
                <T size="xxl" weight="700" accessibilityRole="header" style={{ color: "#FFFFFF", textAlign: "center" }}>
                  {title}
                </T>
                <View style={{ height: 1, backgroundColor: "#3A3A3C" }} />
                {children}
              </View>
              {footer ? <View style={{ marginTop: space.xl }}>{footer}</View> : null}
            </ScrollView>
          </KeyboardAvoidingView>
        </SafeAreaView>
      </View>
    </ForceScheme>
  );
}

/** Shown while RoninArc Cloud wakes up from sleep (the first sign-in in a while), instead of a silent wait. */
export function WakingNote() {
  return (
    <View accessibilityLiveRegion="polite" style={{ flexDirection: "row", alignItems: "center", gap: space.sm, padding: space.md, borderRadius: 8, backgroundColor: "#3A3A3C" }}>
      <ActivityIndicator color="#F1706C" />
      <T size="sm" style={{ color: "#EBE9E4", flex: 1 }}>
        Waking up the server. The first sign-in in a while can take up to a minute.
      </T>
    </View>
  );
}
