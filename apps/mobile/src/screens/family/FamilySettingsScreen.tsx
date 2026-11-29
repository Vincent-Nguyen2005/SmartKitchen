import React, { useEffect, useMemo, useRef, useState } from "react";
import { ArrowLeft } from "lucide-react-native";
import { Pressable, SafeAreaView, ScrollView, StyleSheet, Text, View } from "react-native";
import { ApiFamilySettings } from "../../services/api";
import type { AutoSaveState } from "../../services/autoSave";
import { AppIcon, colors, typography } from "../../theme";
import { TagInput } from "../../components/TagInput";
import { createNotesSaver, notesStatusText, type NotesUpdate } from "./familyNotes";

type Props = {
  settings: ApiFamilySettings | null;
  onSave: (settings: NotesUpdate) => Promise<void>;
  onBack: () => void;
  /** The owner edits; members see the notes read-only (family-service also refuses their changes). */
  canEdit?: boolean;
};

/**
 * Cài đặt gia đình: "Lưu ý ăn uống" tags, saved by themselves right after each add / remove (familyNotes.ts) with a
 * small "Đang lưu… / Đã lưu" status and an inline error. No save button. "Quy ước gia đình" is no longer shown.
 */
export default function FamilySettingsScreen({ settings, onSave, onBack, canEdit = true }: Props): React.JSX.Element {
  const [notes, setNotes] = useState<string[]>(settings?.defaultDietaryRestrictions ?? []);
  const [saveState, setSaveState] = useState<AutoSaveState>({ status: "idle", error: null, field: null });
  // One saver per loaded family settings; it always calls the latest onSave.
  const saveRef = useRef(onSave);
  saveRef.current = onSave;
  const saver = useMemo(
    () => createNotesSaver({ initial: settings?.defaultDietaryRestrictions ?? [], save: (update) => saveRef.current(update), onState: setSaveState }),
    // A new saver only when other settings arrive (another family / a reload), not on every render.
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [settings?.id],
  );
  useEffect(() => { setNotes(settings?.defaultDietaryRestrictions ?? []); }, [settings?.id]); // eslint-disable-line react-hooks/exhaustive-deps

  const status = notesStatusText(saveState);
  return (
    <SafeAreaView style={styles.safeArea}>
      <ScrollView showsVerticalScrollIndicator={false} showsHorizontalScrollIndicator={false} contentContainerStyle={styles.content} keyboardShouldPersistTaps="handled">
        <Pressable accessibilityRole="button" accessibilityLabel="Quay lại gia đình" onPress={onBack} style={styles.backButton}><AppIcon icon={ArrowLeft} color={colors.primary} /><Text style={styles.link}>Gia đình</Text></Pressable>
        <Text style={styles.title}>Cài đặt gia đình</Text>

        <View style={styles.card}>
          <View style={styles.labelRow}>
            <Text style={styles.label}>Lưu ý ăn uống</Text>
            {status ? <Text style={styles.status} accessibilityLiveRegion="polite">{status}</Text> : null}
          </View>
          {canEdit ? (
            <>
              <Text style={styles.hint}>Dùng dấu phẩy hoặc Enter để thêm từng tag.</Text>
              <TagInput
                tags={notes}
                onChange={(tags) => { setNotes(tags); void saver.change(tags); }}
                accessibilityLabel="Thêm tag lưu ý ăn uống"
                placeholder="Ví dụ: ăn chay, không ăn cay"
              />
              {saveState.error ? <Text accessibilityRole="alert" style={styles.error}>{saveState.error}</Text> : null}
            </>
          ) : notes.length > 0 ? (
            <View style={styles.chips}>
              {notes.map((note) => <View key={note} style={styles.chip}><Text style={styles.chipText}>{note}</Text></View>)}
            </View>
          ) : (
            <Text style={styles.hint}>Chưa có lưu ý nào.</Text>
          )}
        </View>
      </ScrollView>
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  safeArea: { backgroundColor: "#F7F8F4", flex: 1 },
  content: { alignSelf: "center", maxWidth: 720, padding: 24, paddingBottom: 40, width: "100%" },
  backButton: { alignItems: "center", alignSelf: "flex-start", flexDirection: "row", gap: 8, marginBottom: 24, minHeight: 44 },
  link: { color: "#2F6B5F", fontSize: typography.body.fontSize, fontWeight: "700" },
  title: { ...typography.pageTitle, color: colors.text, marginBottom: 22, marginTop: 8 },
  card: { backgroundColor: "#FFFFFF", borderColor: "#E3E9E4", borderRadius: 16, borderWidth: 1, padding: 18 },
  labelRow: { alignItems: "center", flexDirection: "row", justifyContent: "space-between", marginBottom: 6 },
  label: { color: "#17211F", fontSize: typography.bodySmall.fontSize, fontWeight: "700" },
  status: { color: "#68736F", fontSize: typography.caption.fontSize },
  hint: { color: "#7A8580", fontSize: typography.caption.fontSize, lineHeight: 18, marginBottom: 8 },
  error: { color: "#B42318", fontSize: typography.caption.fontSize, lineHeight: 18, marginTop: 8 },
  chips: { flexDirection: "row", flexWrap: "wrap", gap: 8 },
  chip: { backgroundColor: "#E4F0E9", borderRadius: 999, paddingHorizontal: 12, paddingVertical: 6 },
  chipText: { color: "#2F6B5F", fontSize: typography.bodySmall.fontSize, fontWeight: "600" },
});
