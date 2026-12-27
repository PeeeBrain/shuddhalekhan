import { describe, expect, test } from 'bun:test';
import { defaultSettings, type MobileSettings } from '../settings';
import { recordingFormat } from '../providers';

// Sarvam and Google are not asserted here: the refusal test marks Sarvam refused for the rest of the process.
describe('recording format per provider', () => {
  test('OpenAI gets M4A on its own host; self-hosted servers, Azure, custom servers and on-device keep WAV', () => {
    const openai: MobileSettings = { ...defaultSettings, transcriptionProvider: 'openai', transcriptionEndpoint: 'https://api.openai.com/v1/audio/transcriptions' };
    expect(recordingFormat(openai, false)).toBe('m4a');
    expect(recordingFormat(openai, true)).toBe('wav');
    expect(recordingFormat({ ...openai, transcriptionEndpoint: 'http://192.168.1.20:8000/v1/audio/transcriptions' }, false)).toBe('wav');
    expect(recordingFormat({ ...openai, transcriptionProvider: 'local-whisper-cpp', transcriptionEndpoint: 'http://192.168.1.20:8080/inference' }, false)).toBe('wav');
    expect(recordingFormat({ ...openai, transcriptionProvider: 'custom-open-ai-compatible' }, false)).toBe('wav');
    expect(recordingFormat({ ...openai, transcriptionProvider: 'azure-speech', transcriptionEndpoint: 'https://eastus.api.cognitive.microsoft.com' }, false)).toBe('wav');
  });
});
