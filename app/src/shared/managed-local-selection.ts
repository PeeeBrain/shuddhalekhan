import { z } from 'zod';
import { localModelInfo } from './local-models';

/** A key from LOCAL_MODEL_INFO: `parakeet`, `granite`, or a catalogue id such as `whisper-small`. */
export const managedLocalModelSchema = z.string().refine(key => localModelInfo(key) !== undefined, 'Unknown local speech model.');
export const managedLocalDeviceSchema = z.enum(['auto', 'cpu', 'cuda']);

export const managedLocalSelectionSchema = z.object({
  model: managedLocalModelSchema,
  /** Per model; a model without an entry uses Auto. */
  devices: z.record(z.string(), managedLocalDeviceSchema),
});

export type ManagedLocalSelection = z.infer<typeof managedLocalSelectionSchema>;
export type ManagedLocalDevice = z.infer<typeof managedLocalDeviceSchema>;

export const DEFAULT_MANAGED_LOCAL: ManagedLocalSelection = {
  model: 'parakeet',
  devices: { parakeet: 'auto', granite: 'auto' },
};

export function resolveManagedLocalSelection(value: unknown): ManagedLocalSelection {
  const parsed = managedLocalSelectionSchema.safeParse(value);
  if (parsed.success) return parsed.data;
  // A model a later catalogue dropped falls back to the default and keeps the other models' processors.
  const devices = z.object({ devices: managedLocalSelectionSchema.shape.devices }).safeParse(value);
  return devices.success
    ? { model: DEFAULT_MANAGED_LOCAL.model, devices: { ...DEFAULT_MANAGED_LOCAL.devices, ...devices.data.devices } }
    : structuredClone(DEFAULT_MANAGED_LOCAL);
}

export function managedLocalDevice(selection: ManagedLocalSelection, model = selection.model): ManagedLocalDevice {
  return selection.devices[model] ?? 'auto';
}

export function managedLocalSupportsDictionary(model: ManagedLocalSelection['model']): boolean {
  return model === 'parakeet';
}
