import React, { useEffect, useMemo, useRef, useState } from "react";
import { ActivityIndicator, Modal, Pressable, ScrollView, StyleSheet, Text, TextInput, View } from "react-native";
import { LogOut, Mail, PackageCheck, Phone, X } from "lucide-react-native";
import { AppIcon, colors, fontFamily, radius, spacing, textStyles, touchTarget, typography, type LucideIcon } from "../../theme";
import { useSession } from "../../services/session";
import { useConfirm } from "../../components/ConfirmDialog";
import ProfileHeader from "../profile/ProfileHeader";
import { deliveredCountText, normalizeVnPhone, phoneProblem, phoneSaveErrorText } from "./shipper";
import { shipperApi } from "./shipperApi";

type Props = { visible: boolean; onClose: () => void; onSignOut: () => void };

/**
 * Hồ sơ for shippers (top bar "Hồ sơ"): the same header as users (avatar with Chụp ảnh / Chọn ảnh, name saved by
 * itself; avatar upload needs no family), phone (editable, saved by itself like the name), email, delivered count,
 * and "Đăng xuất" with a confirm.
 */
export default function ShipperProfileSheet({ visible, onClose, onSignOut }: Props): React.JSX.Element {
  const { user, accessToken } = useSession();
  const api = useMemo(() => shipperApi(accessToken), [accessToken]);
  const [stats, setStats] = useState<{ delivered: number; phone: string | null } | null>(null);
  const [failed, setFailed] = useState(false);
  const { confirm, dialog } = useConfirm();

  useEffect(() => {
    if (!visible) return undefined;
    let active = true;
    setFailed(false);
    api.profile().then((next) => { if (active) setStats(next); }).catch(() => { if (active) setFailed(true); });
    return () => { active = false; };
  }, [visible, api]);

  const signOut = async () => {
    const ok = await confirm({ title: "Đăng xuất khỏi tài khoản?", message: "Bạn sẽ cần đăng nhập lại để nhận đơn.", confirmLabel: "Đăng xuất", cancelLabel: "Hủy", destructive: true });
    if (!ok) return;
    onClose();
    onSignOut();
  };

  return (
    <Modal transparent animationType="fade" visible={visible} onRequestClose={onClose}>
      <View style={local.overlay}>
        <Pressable accessibilityRole="button" accessibilityLabel="Đóng hồ sơ" onPress={onClose} style={StyleSheet.absoluteFill} />
        <View style={local.panel} accessibilityViewIsModal>
          <View style={local.header}>
            <Text style={local.title} accessibilityRole="header">Hồ sơ</Text>
            <Pressable accessibilityRole="button" accessibilityLabel="Đóng" onPress={onClose} style={local.close}><AppIcon icon={X} size="md" /></Pressable>
          </View>
          <ScrollView showsVerticalScrollIndicator={false} keyboardShouldPersistTaps="handled" contentContainerStyle={local.content}>
            <ProfileHeader />
            <PhoneField initial={user?.phone ?? stats?.phone ?? null} />
            <InfoRow icon={Mail} label="Email" value={user?.email ?? ""} />
            <InfoRow icon={PackageCheck} label="Đơn đã giao" value={stats ? deliveredCountText(stats.delivered) : failed ? "Không tải được" : null} />
            <Pressable accessibilityRole="button" accessibilityLabel="Đăng xuất" onPress={() => void signOut()} style={local.signOut}>
              <AppIcon icon={LogOut} size="md" color={colors.danger} />
              <Text style={local.signOutText}>Đăng xuất</Text>
            </Pressable>
          </ScrollView>
        </View>
        {dialog}
      </View>
    </Modal>
  );
}

/** Typing pause after which the phone saves itself (also on blur / "done"), like the name. */
const PHONE_SAVE_DELAY_MS = 1200;
type SaveState = "idle" | "saving" | "saved" | "error";

/**
 * Phone number in Hồ sơ: Vietnamese mobile number, saved by itself (auth-service PATCH /me, normalized to 0xxxxxxxxx,
 * refused when another account uses it). Customers see the new number on their SHIPPING orders, admins in Giao hàng.
 */
function PhoneField({ initial }: { initial: string | null }): React.JSX.Element {
  const { updateProfile } = useSession();
  const [value, setValue] = useState(initial ?? "");
  const [state, setState] = useState<SaveState>("idle");
  const [problem, setProblem] = useState<string | null>(null);
  const saved = useRef(initial ?? "");
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);

  // The number arrived (or changed elsewhere): show it unless the user is typing another one.
  useEffect(() => {
    if (state !== "saving" && (initial ?? "") !== saved.current) {
      saved.current = initial ?? "";
      setValue(saved.current);
    }
  }, [initial, state]);
  useEffect(() => () => { if (timer.current) clearTimeout(timer.current); }, []);

  const save = async (text: string) => {
    if (timer.current) { clearTimeout(timer.current); timer.current = null; }
    const issue = phoneProblem(text);
    setProblem(issue);
    const normalized = normalizeVnPhone(text);
    if (issue || !normalized || normalized === saved.current) return;
    setState("saving");
    try {
      await updateProfile({ phone: normalized });
      saved.current = normalized;
      setValue(normalized);
      setState("saved");
    } catch (error) {
      setState("error");
      setProblem(phoneSaveErrorText(error));
    }
  };
  const onChange = (text: string) => {
    setValue(text);
    setState("idle");
    setProblem(null);
    if (timer.current) clearTimeout(timer.current);
    timer.current = setTimeout(() => void save(text), PHONE_SAVE_DELAY_MS);
  };

  return (
    <View style={local.row}>
      <AppIcon icon={Phone} size="sm" color={colors.primary} />
      <View style={local.flex}>
        <Text style={local.label}>Số điện thoại</Text>
        <TextInput
          accessibilityLabel="Số điện thoại"
          value={value}
          onChangeText={onChange}
          onBlur={() => void save(value)}
          onSubmitEditing={() => void save(value)}
          placeholder="0901 234 567"
          placeholderTextColor={colors.muted}
          keyboardType="phone-pad"
          autoComplete="tel"
          maxLength={20}
          returnKeyType="done"
          style={[local.input, problem && local.inputError]}
        />
        {problem || state === "saving" || state === "saved" ? (
          <Text accessibilityLiveRegion="polite" style={[local.status, problem && local.error]}>{problem ?? (state === "saving" ? "Đang lưu…" : "Đã lưu")}</Text>
        ) : null}
      </View>
    </View>
  );
}

function InfoRow({ icon, label, value }: { icon: LucideIcon; label: string; value: string | null }): React.JSX.Element {
  return (
    <View style={local.row} accessible accessibilityLabel={`${label}: ${value ?? "đang tải"}`}>
      <AppIcon icon={icon} size="sm" color={colors.primary} />
      <View style={local.flex}>
        <Text style={local.label}>{label}</Text>
        {value === null ? <ActivityIndicator size="small" color={colors.primary} style={local.loading} /> : <Text style={local.value}>{value}</Text>}
      </View>
    </View>
  );
}

const local = StyleSheet.create({
  overlay: { backgroundColor: colors.overlay, flex: 1, justifyContent: "flex-end" },
  panel: { alignSelf: "center", backgroundColor: colors.surface, borderTopLeftRadius: radius.lg, borderTopRightRadius: radius.lg, maxHeight: "90%", maxWidth: 720, width: "100%" },
  header: { alignItems: "center", borderBottomColor: colors.border, borderBottomWidth: 1, flexDirection: "row", paddingHorizontal: spacing.lg, paddingVertical: spacing.sm },
  title: { ...textStyles.subheading, flex: 1 },
  close: { alignItems: "center", height: touchTarget, justifyContent: "center", width: touchTarget },
  content: { gap: spacing.md, padding: spacing.lg },
  row: { alignItems: "center", flexDirection: "row", gap: spacing.md, minHeight: touchTarget },
  flex: { flex: 1, minWidth: 0 },
  label: { ...textStyles.labelSmall, color: colors.muted },
  value: { ...textStyles.body },
  loading: { alignSelf: "flex-start" },
  input: { backgroundColor: colors.background, borderColor: colors.border, borderRadius: radius.sm, borderWidth: 1, color: colors.text, fontFamily, fontSize: typography.body.fontSize, marginTop: spacing.xs, minHeight: touchTarget, paddingHorizontal: spacing.md },
  inputError: { borderColor: colors.danger },
  status: { ...textStyles.caption, color: colors.muted, marginTop: spacing.xs },
  error: { color: colors.danger },
  signOut: { alignItems: "center", borderTopColor: colors.border, borderTopWidth: 1, flexDirection: "row", gap: spacing.md, minHeight: 52, marginTop: spacing.sm },
  signOutText: { ...textStyles.label, color: colors.danger },
});
