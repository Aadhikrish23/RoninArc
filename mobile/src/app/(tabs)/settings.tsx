import { useState } from "react";
import { Alert, Linking, View } from "react-native";
import { router } from "expo-router";
import Constants from "expo-constants";
import { api, CLOUD_URL } from "@/api/client";
import { useAuth } from "@/auth/AuthProvider";
import { Button, Field, PageHeader, Screen, T } from "@/ui/components";
import { SettingsNote, SettingsPanel, SettingsRow, SettingsSection } from "@/ui/settings";
import { space, useColors } from "@/ui/theme";

/** The version of this build (app.config.ts `version`, which each release sets). */
const VERSION = Constants.expoConfig?.version ?? "";

function Avatar({ name }: { name: string }) {
  const c = useColors();
  return (
    <View style={{ width: 40, height: 40, borderRadius: 20, backgroundColor: c.accentSoft, alignItems: "center", justifyContent: "center" }} accessibilityElementsHidden>
      <T weight="700" tone="accent">
        {name.slice(0, 1).toUpperCase()}
      </T>
    </View>
  );
}

export default function Settings() {
  const { user, signOut } = useAuth();
  const [busy, setBusy] = useState<"password" | "out" | "delete" | null>(null);
  const [changing, setChanging] = useState(false);
  const [linkSent, setLinkSent] = useState<string | null>(null);
  const [passwordError, setPasswordError] = useState<string | null>(null);
  const [deleting, setDeleting] = useState(false);
  const [deletePassword, setDeletePassword] = useState("");
  const [deleteError, setDeleteError] = useState<string | null>(null);

  const name = user?.name ?? "";

  const sendPasswordLink = async () => {
    setBusy("password");
    setPasswordError(null);
    try {
      const res = await api<{ Message: string }>("/auth/password-link", { method: "POST" });
      setLinkSent(res?.Message ?? "We emailed you a link.");
    } catch (e) {
      setPasswordError(e instanceof Error ? e.message : "Couldn't send the link.");
    } finally {
      setBusy(null);
    }
  };

  const deleteAccount = () => {
    Alert.alert("Delete your account?", "This deletes your RoninArc account and library everywhere, including on PCs that sync with it. It can't be undone.", [
      { text: "Keep it", style: "cancel" },
      {
        text: "Delete",
        style: "destructive",
        onPress: async () => {
          setBusy("delete");
          setDeleteError(null);
          try {
            await api("/auth/account", { method: "DELETE", body: { password: deletePassword } });
            await signOut();
          } catch (e) {
            setDeleteError(e instanceof Error ? e.message : "Couldn't delete the account.");
          } finally {
            setBusy(null);
          }
        },
      },
    ]);
  };

  return (
    <Screen>
      <PageHeader title="Settings" />

      <SettingsSection title="Account">
        <SettingsPanel>
          <SettingsRow
            lead={<Avatar name={name} />}
            label={name}
            detail={user?.email ? `${user.email} · Signed in on this phone` : "Signed in on this phone"}
            actions={<Button title="Log out" size="sm" variant="outline" loading={busy === "out"} onPress={() => (setBusy("out"), signOut().finally(() => setBusy(null)))} />}
          />
        </SettingsPanel>
      </SettingsSection>

      <SettingsSection title="Security">
        <SettingsPanel>
          <SettingsRow
            label="Password"
            detail="We email a link to your account's email; opening it lets you set a new password, no need for the old one. Saving it signs you out everywhere."
            actions={
              changing ? undefined : <Button title="Change password" size="sm" variant="outline" onPress={() => setChanging(true)} />
            }
          >
            {changing ? (
              <View style={{ gap: space.md }}>
                {linkSent ? (
                  <T size="sm" accessibilityLiveRegion="polite">
                    {linkSent}
                  </T>
                ) : null}
                {passwordError ? (
                  <T tone="danger" size="sm" accessibilityLiveRegion="polite">
                    {passwordError}
                  </T>
                ) : null}
                <View style={{ flexDirection: "row", gap: space.sm, flexWrap: "wrap" }}>
                  {linkSent ? null : <Button title="Email me a link" size="sm" variant="solid" loading={busy === "password"} onPress={sendPasswordLink} />}
                  <Button
                    title={linkSent ? "Done" : "Cancel"}
                    size="sm"
                    variant="ghost"
                    onPress={() => {
                      setChanging(false);
                      setLinkSent(null);
                      setPasswordError(null);
                    }}
                  />
                </View>
              </View>
            ) : null}
          </SettingsRow>
        </SettingsPanel>
      </SettingsSection>

      <SettingsSection title="Delete account">
        <SettingsPanel danger>
          <SettingsRow
            label="Delete your RoninArc account"
            detail="Permanently removes your account, library, reviews, collections and activity history, on every device that syncs with it. This can't be undone."
            actions={deleting ? undefined : <Button title="Delete account…" size="sm" variant="danger" onPress={() => setDeleting(true)} />}
          >
            {deleting ? (
              <View style={{ gap: space.md }}>
                <Field label="Confirm password" value={deletePassword} onChangeText={setDeletePassword} secureTextEntry autoComplete="current-password" />
                {deleteError ? (
                  <T tone="danger" size="sm" accessibilityLiveRegion="polite">
                    {deleteError}
                  </T>
                ) : null}
                <View style={{ flexDirection: "row", gap: space.sm, flexWrap: "wrap" }}>
                  <Button title="Delete account" size="sm" variant="dangerSolid" disabled={!deletePassword} loading={busy === "delete"} onPress={deleteAccount} />
                  <Button title="Cancel" size="sm" variant="ghost" onPress={() => (setDeleting(false), setDeletePassword(""), setDeleteError(null))} />
                </View>
              </View>
            ) : null}
          </SettingsRow>
        </SettingsPanel>
      </SettingsSection>

      <SettingsNote>
        <T size="xs" tone="faint" onLongPress={() => Linking.openURL(`${CLOUD_URL}/health`)}>
          {`RoninArc ${VERSION}. Game data from IGDB.com.`}
        </T>
      </SettingsNote>
    </Screen>
  );
}
