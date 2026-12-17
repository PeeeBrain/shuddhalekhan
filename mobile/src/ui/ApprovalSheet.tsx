import { useContext, useState } from 'react';
import { Modal, ScrollView, StyleSheet, Text, View } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { describeArguments, humanizeName } from '@shuddhalekhan/shared/mcp';
import type { useMobileApp } from '../useMobileApp';
import type { ApprovalDecision } from '../controller';
import { Button, Card, ReducedMotionContext, color, type } from './kit';

type Approval = NonNullable<ReturnType<typeof useMobileApp>['approval']>;

// Any dismissal (swipe down, Deny) denies. Only the explicit button approves, and only this one call.
export function ApprovalSheet({ approval, onResolve }: { approval: Approval | null; onResolve: (decision: ApprovalDecision) => void }) {
  const reduceMotion = useContext(ReducedMotionContext);
  // Keep the last request on screen while the sheet slides away, so it doesn't blank mid-dismissal.
  const [shown, setShown] = useState(approval);
  const [showRaw, setShowRaw] = useState(false);
  if (approval && approval !== shown) { setShown(approval); setShowRaw(false); }
  const fields = shown ? describeArguments(parseArguments(shown.arguments)) : null;
  const decide = (approved: boolean) => {
    if (shown) onResolve({ runId: shown.runId, approvalId: shown.approvalId, approved });
  };
  return (
    <Modal
      key={shown?.approvalId ?? 'approval'}
      visible={approval !== null}
      animationType={reduceMotion ? 'none' : 'slide'}
      presentationStyle="pageSheet"
      allowSwipeDismissal
      onRequestClose={() => decide(false)}
    >
      <SafeAreaView style={a.screen} edges={['bottom', 'left', 'right']}>
        <ScrollView contentContainerStyle={a.content}>
          <Text style={type.title} accessibilityRole="header">
            {shown ? humanizeName(shown.toolName) : null}
          </Text>
          {shown ? <Text style={type.footnote}>Run {shown.toolName} on {shown.serverName}?</Text> : null}
          <Card agent>
            {fields?.map(([key, value]) => (
              <View key={key} style={a.field}>
                <Text style={type.caption}>{key}</Text>
                <Text style={type.body} selectable>{value}</Text>
              </View>
            ))}
            {fields ? <Button label={showRaw ? 'Hide Raw Arguments' : 'Show Raw Arguments'} kind="ghost" small onPress={() => setShowRaw(v => !v)} /> : null}
            {!fields || showRaw ? (
              !shown?.arguments || shown.arguments === '{}'
                ? <Text style={type.footnote}>No arguments.</Text>
                : <Text style={a.args} selectable>{shown.arguments}</Text>
            ) : null}
          </Card>
        </ScrollView>
        <View style={a.actions}>
          <Button label="Approve Once" kind="agent" wide disabled={approval === null} onPress={() => decide(true)} />
          <Button label="Deny" kind="secondary" wide disabled={approval === null} onPress={() => decide(false)} />
        </View>
      </SafeAreaView>
    </Modal>
  );
}

function parseArguments(raw: string): unknown {
  try { return JSON.parse(raw); } catch { return null; }
}

const a = StyleSheet.create({
  screen: { flex: 1, backgroundColor: color.page },
  content: { padding: 20, paddingTop: 28, gap: 8 },
  field: { gap: 2 },
  args: { fontFamily: 'Menlo', fontSize: 14, lineHeight: 20, color: color.text },
  actions: { padding: 20, gap: 10 },
});
