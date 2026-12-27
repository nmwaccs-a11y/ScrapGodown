import { createContext, useContext, useEffect, useState, type ReactNode } from 'react';
import { Volume2, VolumeX } from 'lucide-react';
import { createButtonPlayer } from './button-player';
import tap from './button-tap.wav?inline';

const preference = 'scrap-godown:button-sounds';
const player = createButtonPlayer(tap);
const SoundContext = createContext({ enabled: true, toggle: () => {} });

function readPreference() {
  try { return localStorage.getItem(preference) !== 'off'; }
  catch { return true; }
}

export function ButtonSounds({ children }: { children: ReactNode }) {
  const [enabled, setEnabled] = useState(readPreference);

  useEffect(() => {
    function sync(event: StorageEvent) {
      if (event.key === preference || event.key === null) setEnabled(readPreference());
    }
    window.addEventListener('storage', sync);
    return () => window.removeEventListener('storage', sync);
  }, []);

  useEffect(() => {
    if (!enabled) return;
    // A single click event covers mouse, touch and keyboard activation, including icons.
    function press(event: MouseEvent) {
      if (!(event.target instanceof Element)) return;
      const control = event.target.closest('button, summary, .button input[type="file"]');
      if (!control || control.matches(':disabled, [aria-disabled="true"], [data-sound-toggle]')) return;
      void player.play(control.classList.contains('primary'));
    }
    document.addEventListener('click', press, true);
    return () => {
      document.removeEventListener('click', press, true);
      player.stop();
    };
  }, [enabled]);

  function toggle() {
    setEnabled(!enabled);
    try { localStorage.setItem(preference, enabled ? 'off' : 'on'); }
    catch { /* The current tab still remembers the setting. */ }
    if (!enabled) void player.play();
  }

  return <SoundContext.Provider value={{ enabled, toggle }}>{children}</SoundContext.Provider>;
}

export function SoundToggle({ compact = false }: { compact?: boolean }) {
  const { enabled, toggle } = useContext(SoundContext);
  const Icon = enabled ? Volume2 : VolumeX;
  return <button type="button" data-sound-toggle aria-label="Button sounds" aria-pressed={enabled}
    title={enabled ? 'Mute button sounds' : 'Enable button sounds'}
    className={compact ? 'icon-button' : undefined} onClick={toggle}>
    <Icon size={compact ? 18 : 16} aria-hidden="true"/>
    {!compact && <>Button sounds <span>{enabled ? 'On' : 'Off'}</span></>}
  </button>;
}
