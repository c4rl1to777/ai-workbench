import { useEffect, useState } from 'preact/hooks';
import {
  DEFAULT_SETTINGS,
  getSettings,
  setSettings,
  type Settings,
} from '../shared/settings';

interface SettingsDialogProps {
  open: boolean;
  onClose: () => void;
  onSaved?: (settings: Settings) => void;
}

export function SettingsDialog(props: SettingsDialogProps) {
  const { open, onClose, onSaved } = props;
  const [apiKey, setApiKey] = useState<string>('');
  const [baseUrl, setBaseUrl] = useState<string>(DEFAULT_SETTINGS.baseUrl);
  const [model, setModel] = useState<string>(DEFAULT_SETTINGS.model);
  const [temperature, setTemperature] = useState<string>(
    String(DEFAULT_SETTINGS.temperature),
  );
  const [maxTokens, setMaxTokens] = useState<string>(
    String(DEFAULT_SETTINGS.maxTokens),
  );
  const [loading, setLoading] = useState<boolean>(false);
  const [saving, setSaving] = useState<boolean>(false);
  const [error, setError] = useState<string>('');
  const [savedAt, setSavedAt] = useState<number>(0);

  useEffect(() => {
    if (!open) return;
    let cancelled = false;
    setLoading(true);
    setError('');
    setSavedAt(0);
    getSettings()
      .then((s) => {
        if (cancelled) return;
        setApiKey(s.apiKey);
        setBaseUrl(s.baseUrl);
        setModel(s.model);
        setTemperature(String(s.temperature));
        setMaxTokens(String(s.maxTokens));
      })
      .catch((err) => {
        if (cancelled) return;
        setError(err instanceof Error ? err.message : String(err));
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [open]);

  useEffect(() => {
    if (!open) return;
    const onKey = (ev: KeyboardEvent) => {
      if (ev.key === 'Escape') {
        ev.preventDefault();
        onClose();
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [open, onClose]);

  if (!open) return null;

  const handleSave = async () => {
    setSaving(true);
    setError('');
    try {
      const tempNum = Number(temperature);
      const maxNum = Number(maxTokens);
      const patch: Partial<Settings> = {
        apiKey: apiKey.trim(),
        baseUrl: baseUrl.trim() || DEFAULT_SETTINGS.baseUrl,
        model: model.trim() || DEFAULT_SETTINGS.model,
        temperature: Number.isFinite(tempNum) ? tempNum : DEFAULT_SETTINGS.temperature,
        maxTokens:
          Number.isFinite(maxNum) && maxNum > 0
            ? Math.floor(maxNum)
            : DEFAULT_SETTINGS.maxTokens,
      };
      await setSettings(patch);
      const merged: Settings = { ...DEFAULT_SETTINGS, ...patch } as Settings;
      setSavedAt(Date.now());
      onSaved?.(merged);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setSaving(false);
    }
  };

  return (
    <div
      class="modal-overlay"
      onClick={(ev) => {
        if (ev.target === ev.currentTarget) onClose();
      }}
    >
      <div class="modal-panel settings-dialog" role="dialog" aria-modal="true">
        <div class="modal-header">Settings</div>
        {loading ? (
          <div class="settings-loading">Loading…</div>
        ) : (
          <div class="settings-form">
            <label class="settings-field">
              <span>API key</span>
              <input
                type="password"
                autocomplete="off"
                spellcheck={false}
                value={apiKey}
                onInput={(e) =>
                  setApiKey((e.target as HTMLInputElement).value)
                }
                placeholder="sk-…"
              />
            </label>
            <label class="settings-field">
              <span>Base URL</span>
              <input
                type="text"
                autocomplete="off"
                spellcheck={false}
                value={baseUrl}
                onInput={(e) =>
                  setBaseUrl((e.target as HTMLInputElement).value)
                }
                placeholder={DEFAULT_SETTINGS.baseUrl}
              />
            </label>
            <label class="settings-field">
              <span>Model</span>
              <input
                type="text"
                autocomplete="off"
                spellcheck={false}
                value={model}
                onInput={(e) => setModel((e.target as HTMLInputElement).value)}
                placeholder={DEFAULT_SETTINGS.model}
              />
            </label>
            <div class="settings-row">
              <label class="settings-field">
                <span>Temperature</span>
                <input
                  type="number"
                  step="0.1"
                  min="0"
                  max="2"
                  value={temperature}
                  onInput={(e) =>
                    setTemperature((e.target as HTMLInputElement).value)
                  }
                />
              </label>
              <label class="settings-field">
                <span>Max tokens</span>
                <input
                  type="number"
                  step="1"
                  min="1"
                  value={maxTokens}
                  onInput={(e) =>
                    setMaxTokens((e.target as HTMLInputElement).value)
                  }
                />
              </label>
            </div>
            {error && <div class="settings-error">{error}</div>}
            {savedAt > 0 && !error && (
              <div class="settings-saved">Saved ✓</div>
            )}
          </div>
        )}
        <div class="modal-actions">
          <button type="button" onClick={onClose} disabled={saving}>
            Close
          </button>
          <button
            type="button"
            class="btn-install"
            onClick={() => void handleSave()}
            disabled={saving || loading}
          >
            {saving ? 'Saving…' : 'Save'}
          </button>
        </div>
      </div>
    </div>
  );
}