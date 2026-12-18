/* oxlint-disable react/only-export-components -- Native screens share these controls and their style tokens. */
import { createContext, type ReactNode } from 'react';
import { Pressable, StyleSheet, Text, View } from 'react-native';
import { Host, Image } from '@expo/ui/swift-ui';

export const ReducedMotionContext = createContext(true);

// iOS dark surfaces. Blue = Dictation/interaction, Vermilion = Agent Mode only.
export const color = {
  blue: '#64ACFF',
  primary: '#0064D8',
  agentPrimary: '#AD3F27',
  vermilion: '#FF866C',
  canvas: '#000000',
  page: '#000000',
  card: '#1C1C1E',
  raised: '#2C2C2E',
  hairline: '#414144',
  text: '#FFFFFF',
  muted: '#AAAAB0',
  onSignal: '#FFFFFF',
  red: '#FF6961',
  green: '#30D158',
  ochre: '#FFCC00',
  agentCard: '#1C1C1E',
  agentBorder: '#414144',
};

// iOS text styles; system font (SF) and Dynamic Type come from leaving fontFamily unset.
export const type = StyleSheet.create({
  largeTitle: { fontSize: 34, lineHeight: 41, letterSpacing: -0.7, fontWeight: '700', color: color.text },
  title: { fontSize: 20, fontWeight: '600', color: color.text },
  headline: { fontSize: 17, fontWeight: '600', color: color.text },
  body: { fontSize: 17, color: color.text, lineHeight: 24 },
  footnote: { fontSize: 13, color: color.muted, lineHeight: 18 },
  caption: { fontSize: 12, color: color.muted, fontWeight: '500' },
});

type ButtonKind = 'primary' | 'agent' | 'secondary' | 'ghost' | 'destructive';

export function Button({ label, accessibilityLabel = label, onPress, kind = 'secondary', small, wide, disabled }: {
  label: string;
  /** Spoken name when the visible label needs its row for context, like Start beside Keyboard Session. */
  accessibilityLabel?: string;
  onPress: () => void;
  kind?: ButtonKind;
  small?: boolean;
  wide?: boolean;
  disabled?: boolean;
}) {
  const filled = (kind === 'primary' || kind === 'agent') && wide;
  const ink = filled ? color.onSignal : kind === 'destructive' ? color.red : kind === 'agent' ? color.vermilion : kind === 'secondary' ? color.text : color.blue;
  const backgroundColor = filled ? (kind === 'agent' ? color.agentPrimary : color.primary)
    : (wide && kind !== 'ghost') || kind === 'secondary' ? color.raised : 'transparent';
  return (
    <Pressable
      accessibilityRole="button" accessibilityLabel={accessibilityLabel} accessibilityState={{ disabled: !!disabled }}
      disabled={disabled} onPress={onPress}
      style={({ pressed }) => [styles.button, {
        backgroundColor, borderRadius: wide ? 15 : 11, opacity: disabled ? 0.4 : pressed ? 0.65 : 1,
        minHeight: wide ? 52 : 44, paddingHorizontal: small ? 12 : 14,
        alignSelf: wide ? 'stretch' : 'center',
      }]}
    >
      <Text style={[small ? styles.compact : type.headline, { color: ink, flexShrink: 1, fontWeight: filled || kind === 'primary' ? '600' : '500', textAlign: 'center' }]}>{label}</Text>
    </Pressable>
  );
}

export function ActionRow({ title, detail, onPress, disabled, download }: {
  title: string; detail?: string;
  onPress: () => void; disabled?: boolean; download?: boolean;
}) {
  return (
    <Pressable accessibilityRole="button" disabled={disabled} accessibilityState={{ disabled: !!disabled }}
      onPress={onPress} style={({ pressed }) => [styles.row, { backgroundColor: pressed ? color.raised : color.card, opacity: disabled ? 0.5 : 1 }]}>
      <View style={{ flex: 1, gap: 3 }}>
        <Text style={type.body}>{title}</Text>
        {detail ? <Text style={type.footnote}>{detail}</Text> : null}
      </View>
      {download ? <Glyph name="arrow.down.circle" size={21} tint={color.blue} /> : <Glyph name="chevron.right" size={14} tint={color.muted} />}
    </Pressable>
  );
}

type SFSymbol = Parameters<typeof Image>[0]['systemName'];

/** A decorative SF Symbol inside React Native layout; the control around it carries the label. */
export function Glyph({ name, size, tint }: { name: SFSymbol; size: number; tint: string }) {
  return (
    <View pointerEvents="none" accessibilityElementsHidden importantForAccessibility="no-hide-descendants">
      <Host style={{ width: size + 4, height: size + 4 }} colorScheme="dark"><Image systemName={name} size={size} color={tint} /></Host>
    </View>
  );
}

/** A toolbar button that shows only a symbol, like the gear in a navigation bar. */
export function IconButton({ symbol, label, onPress, disabled }: { symbol: SFSymbol; label: string; onPress: () => void; disabled?: boolean }) {
  return (
    <Pressable accessibilityRole="button" accessibilityLabel={label} accessibilityState={{ disabled: !!disabled }} disabled={disabled} onPress={onPress}
      hitSlop={8} style={({ pressed }) => [styles.icon, { opacity: disabled ? 0.4 : pressed ? 0.5 : 1 }]}>
      <Glyph name={symbol} size={22} tint={color.blue} />
    </Pressable>
  );
}

export function Card({ children, agent }: { children: ReactNode; agent?: boolean }) {
  return <View style={[styles.card, agent && styles.agentCard]}>{children}</View>;
}

export const styles = StyleSheet.create({
  icon: { minWidth: 44, minHeight: 44, alignItems: 'center', justifyContent: 'center' },
  group: { borderRadius: 16, overflow: 'hidden', backgroundColor: color.hairline, gap: StyleSheet.hairlineWidth },
  row: { flexDirection: 'row', alignItems: 'center', minHeight: 52, paddingHorizontal: 16, paddingVertical: 12, gap: 12 },
  card: {
    backgroundColor: color.card,
    borderRadius: 16,
    padding: 16,
    gap: 12,
  },
  compact: { fontSize: 15, lineHeight: 20 },
  agentCard: { backgroundColor: color.agentCard, borderColor: color.agentBorder, borderRadius: 18 },
  button: { flexDirection: 'row', alignItems: 'center', justifyContent: 'center', minWidth: 44, maxWidth: '100%', gap: 6, paddingVertical: 8 },
  buttons: { flexDirection: 'row', flexWrap: 'wrap', gap: 8 },
});
