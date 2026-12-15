import { Moon, Sun } from 'lucide-react';
import { useTheme } from './theme';

export default function ThemeButton() {
  const [theme, toggleTheme] = useTheme();
  const label = theme === 'dark' ? 'Switch to light theme' : 'Switch to dark theme';
  const Icon = theme === 'dark' ? Sun : Moon;
  return <button type="button" className="df-icon-button" title={label} aria-label={label} onClick={toggleTheme}>
    <Icon size={19} aria-hidden="true" />
  </button>;
}
