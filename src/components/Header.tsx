import React, { useState, useEffect } from 'react';
import { Bell, Search, Settings, Menu, Sun, Moon, Compass } from 'lucide-react';
import { doc, getDoc, collection, getDocs, query, where, limit } from 'firebase/firestore';
import { db, isFirebaseConfigured } from '../lib/firebase';
import { OlmeraWordmark } from './brand/OlmeraWordmark';
import {
  THEME_CHANGE_EVENT,
  applyThemeMode,
  getInitialDarkMode,
} from '../utils/theme';
import {
  PROFILE_UPDATED_EVENT,
  ProfileUpdatedDetail,
  resolveUserPhotoUrl,
} from '../services/storage/avatarUpload';

interface HeaderProps {
  role: 'admin' | 'doctor' | 'patient';
  user: any;
  onToggleSidebar: () => void;
  setView?: (view: any) => void;
}

export function Header({ role, user, onToggleSidebar, setView }: HeaderProps) {
  const [isDarkMode, setIsDarkMode] = useState<boolean>(() => getInitialDarkMode());
  const [searchQuery, setSearchQuery] = useState('');
  const [avatarUrl, setAvatarUrl] = useState<string | null>(() =>
    resolveUserPhotoUrl({ userId: user?.uid, authPhotoUrl: user?.photoURL })
  );
  const [avatarFailed, setAvatarFailed] = useState(false);
  const [displayNameOverride, setDisplayNameOverride] = useState<string | null>(null);

  useEffect(() => {
    setAvatarFailed(false);
    setDisplayNameOverride(null);
    const initial = resolveUserPhotoUrl({ userId: user?.uid, authPhotoUrl: user?.photoURL });
    setAvatarUrl(initial);

    if (!user?.uid || !isFirebaseConfigured) return;
    let cancelled = false;

    // Doctor documents use their own IDs and are linked to the auth account via
    // `user_id`, so they must be queried rather than fetched by auth UID.
    const loadProfileDoc = async (): Promise<Record<string, any> | null> => {
      if (role === 'doctor') {
        const q = query(collection(db, 'doctors'), where('user_id', '==', user.uid), limit(1));
        const snap = await getDocs(q);
        return snap.empty ? null : snap.docs[0].data();
      }
      const collectionName = role === 'admin' ? 'admins' : 'patients';
      const snap = await getDoc(doc(db, collectionName, user.uid));
      return snap.exists() ? snap.data() : null;
    };

    loadProfileDoc()
      .then((data) => {
        if (cancelled || !data) return;
        const remotePhoto = typeof data?.photo_url === 'string' && data.photo_url ? data.photo_url : null;
        if (remotePhoto) {
          setAvatarUrl(remotePhoto);
          setAvatarFailed(false);
          try {
            localStorage.setItem(`olmera_avatar_${user.uid}`, remotePhoto);
          } catch {
            // ignore storage quota errors
          }
        }
        const remoteName = data?.full_name || data?.name;
        if (typeof remoteName === 'string' && remoteName.trim()) {
          setDisplayNameOverride(remoteName.trim());
        }
      })
      .catch(() => {
        // non-fatal: keep cached/auth fallback
      });

    return () => {
      cancelled = true;
    };
  }, [user?.uid, user?.photoURL, role]);

  useEffect(() => {
    const onProfileUpdated = (e: Event) => {
      const detail = (e as CustomEvent<ProfileUpdatedDetail>).detail;
      if (!detail || !user?.uid || detail.userId !== user.uid) return;
      if (detail.photoUrl !== undefined) {
        setAvatarUrl(detail.photoUrl || null);
        setAvatarFailed(false);
      }
      if (detail.fullName) {
        setDisplayNameOverride(detail.fullName);
      }
    };
    window.addEventListener(PROFILE_UPDATED_EVENT, onProfileUpdated);
    return () => window.removeEventListener(PROFILE_UPDATED_EVENT, onProfileUpdated);
  }, [user?.uid]);

  useEffect(() => {
    applyThemeMode(getInitialDarkMode());
    const onThemeChange = (e: Event) => {
      const detail = (e as CustomEvent<{ isDark: boolean }>).detail;
      if (typeof detail?.isDark === 'boolean') {
        setIsDarkMode(detail.isDark);
      } else {
        setIsDarkMode(document.documentElement.classList.contains('dark'));
      }
    };
    window.addEventListener(THEME_CHANGE_EVENT, onThemeChange);
    return () => window.removeEventListener(THEME_CHANGE_EVENT, onThemeChange);
  }, []);

  const toggleDarkMode = () => {
    const nextDark = !document.documentElement.classList.contains('dark');
    applyThemeMode(nextDark);
    setIsDarkMode(nextDark);
  };

  const getRoleLabel = () => {
    switch (role) {
      case 'admin': return 'Hospital Admin';
      case 'doctor': return 'Clinical Specialist';
      case 'patient': return 'Patient Portal';
      default: return 'Olmera';
    }
  };

  const handleNavigateNotifications = () => {
    if (!setView) return;
    if (role === 'admin') {
      setView('admin-notifications');
    } else if (role === 'doctor') {
      setView('doctor-notifications');
    } else {
      setView('patient-notifications');
    }
  };

  const handleNavigateSettings = () => {
    if (!setView) return;
    if (role === 'doctor') {
      setView('doctor-settings');
    } else {
      setView('settings');
    }
  };

  const handleNavigateProfile = () => {
    if (!setView) return;
    if (role === 'patient') {
      setView('patient-profile');
    } else if (role === 'doctor') {
      setView('doctor-profile');
    } else {
      setView('admin-users');
    }
  };

  const handleNavigateLocationMap = () => {
    if (!setView) return;
    setView('patient-location-map');
  };

  const handleSearchSubmit = (e?: React.FormEvent) => {
    if (e) e.preventDefault();
    if (!setView) return;
    if (role === 'patient') {
      setView('patient-find-doctor');
    } else if (role === 'doctor') {
      setView('doctor-patients');
    } else {
      setView('admin-patients');
    }
  };

  return (
    <header className="h-16 sm:h-20 bg-[var(--color-surface)]/95 border-b border-[var(--color-line)] flex items-center justify-between gap-2 px-3 sm:px-6 lg:px-8 sticky top-0 z-40 backdrop-blur-md transition-all duration-300 pt-[var(--safe-area-inset-top)]">
      <div className="flex items-center gap-2 sm:gap-4 min-w-0">
        <button
          onClick={onToggleSidebar}
          className="lg:hidden p-2 hover:bg-[var(--color-surface-subtle)] rounded-xl text-[var(--color-muted)] hover:text-[var(--color-ink)] transition-colors min-h-[44px] min-w-[44px] flex items-center justify-center shrink-0"
          aria-label="Toggle navigation menu"
          title="Toggle Navigation Menu"
        >
          <Menu size={20} />
        </button>

        {/* Brand Wordmark in Header */}
        <div
          className="flex items-center gap-3 cursor-pointer min-w-0"
          onClick={() => setView?.('dashboard')}
          title="Go to Dashboard Overview"
        >
          <OlmeraWordmark className="h-6 sm:h-7 w-auto shrink-0" />
          <div className="hidden sm:block h-5 w-[1px] bg-[var(--color-line)] shrink-0"></div>
          <div className="hidden sm:flex items-center gap-2 min-w-0">
            <span className="text-xs font-semibold text-[var(--color-muted)] font-sans truncate">
              {getRoleLabel()}
            </span>
            <span className="w-1.5 h-1.5 rounded-full bg-[var(--color-primary)] opacity-80 shrink-0"></span>
          </div>
        </div>
      </div>

      <div className="flex items-center gap-1.5 sm:gap-2.5 md:gap-3 shrink-0">
        {/* Search Input Bar */}
        <form 
          onSubmit={handleSearchSubmit}
          className="hidden md:flex items-center gap-2 bg-[var(--color-surface-subtle)] border border-[var(--color-line)] px-3 py-1.5 rounded-xl focus-within:border-[var(--color-primary)] transition-all min-h-[40px]"
        >
          <button
            type="submit"
            className="text-[var(--color-muted)] hover:text-[var(--color-primary)] transition-colors p-1"
            title="Search"
            aria-label="Submit search"
          >
            <Search size={16} />
          </button>
          <input 
            type="text" 
            value={searchQuery}
            onChange={(e) => setSearchQuery(e.target.value)}
            placeholder={role === 'doctor' ? "Search patient records..." : "Search doctors, hospitals..."}
            className="bg-transparent border-none outline-none text-xs w-36 lg:w-48 xl:w-56 placeholder:text-[var(--color-muted)] text-[var(--color-ink)] font-ui"
          />
        </form>

        {/* Healthcare GPS Map Shortcut (Patients) */}
        {role === 'patient' && (
          <button
            type="button"
            onClick={handleNavigateLocationMap}
            className="p-2.5 rounded-xl border border-[var(--color-line)] text-[var(--color-muted)] hover:text-[var(--color-primary)] hover:bg-[var(--color-surface-subtle)] transition-all min-h-[44px] min-w-[44px] flex items-center justify-center"
            title="Healthcare GPS Map & Facilities"
            aria-label="Healthcare GPS Map & Facilities"
          >
            <Compass size={18} />
          </button>
        )}

        {/* Theme Mode Toggle (Sun/Moon) */}
        <button 
          type="button"
          onClick={toggleDarkMode}
          className="p-2.5 rounded-xl border border-[var(--color-line)] text-[var(--color-muted)] hover:text-[var(--color-ink)] hover:bg-[var(--color-surface-subtle)] transition-all min-h-[44px] min-w-[44px] flex items-center justify-center"
          title={isDarkMode ? "Switch to Light Theme" : "Switch to Dark Theme"}
          aria-label={isDarkMode ? "Switch to Light Theme" : "Switch to Dark Theme"}
        >
          {isDarkMode ? <Sun size={18} /> : <Moon size={18} />}
        </button>

        {/* Notifications Icon Button */}
        <button 
          type="button"
          onClick={handleNavigateNotifications}
          className="p-2.5 hover:bg-[var(--color-surface-subtle)] rounded-xl border border-[var(--color-line)] text-[var(--color-muted)] hover:text-[var(--color-ink)] transition-all relative min-h-[44px] min-w-[44px] flex items-center justify-center"
          title="Clinical & System Notifications"
          aria-label="Clinical & System Notifications"
        >
          <Bell size={18} />
          <span className="absolute top-2.5 right-2.5 w-2 h-2 bg-[var(--color-accent)] rounded-full"></span>
        </button>

        {/* Settings Icon Button */}
        <button 
          type="button"
          onClick={handleNavigateSettings}
          className="hidden sm:flex p-2.5 hover:bg-[var(--color-surface-subtle)] rounded-xl border border-[var(--color-line)] text-[var(--color-muted)] hover:text-[var(--color-ink)] transition-all min-h-[44px] min-w-[44px] items-center justify-center"
          title="Account & Portal Settings"
          aria-label="Account & Portal Settings"
        >
          <Settings size={18} />
        </button>

        {/* User Profile Button */}
        <button
          type="button"
          onClick={handleNavigateProfile}
          className="flex items-center gap-2.5 pl-2 sm:pl-3 border-l border-[var(--color-line)] hover:opacity-80 transition-opacity min-h-[44px] text-left"
          title="View User Profile"
          aria-label="View User Profile"
        >
          <div className="hidden sm:block text-right">
            <p className="text-xs font-semibold text-[var(--color-ink)] leading-none capitalize truncate max-w-[120px]">
              {displayNameOverride || user?.displayName || user?.email?.split('@')[0] || 'Patient'}
            </p>
            <p className="text-[10px] text-[var(--color-muted)] uppercase tracking-wider mt-1 font-medium">
              Verified {role}
            </p>
          </div>
          <div className="w-9 h-9 bg-[var(--color-mist)] text-[var(--color-primary)] rounded-xl flex items-center justify-center font-bold text-xs border border-[var(--color-line)] shadow-inner overflow-hidden shrink-0">
            {avatarUrl && !avatarFailed ? (
              <img
                src={avatarUrl}
                alt={displayNameOverride || user?.displayName || 'Profile'}
                className="w-full h-full object-cover"
                onError={() => setAvatarFailed(true)}
              />
            ) : (
              (displayNameOverride?.[0] || user?.displayName?.[0] || user?.email?.[0] || 'O').toUpperCase()
            )}
          </div>
        </button>
      </div>
    </header>
  );
}
