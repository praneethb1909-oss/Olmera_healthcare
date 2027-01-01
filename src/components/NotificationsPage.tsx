import React, { useState, useEffect, useCallback } from 'react';
import {
  Bell, Calendar, Receipt, FileText, AlertCircle, Info, CheckCircle2,
  Trash2, Clock, Settings
} from 'lucide-react';
import { useAuth } from '../contexts/AuthContext';
import { MedicareWaveLoader } from './common/MedicareWaveLoader';
import { notificationService, ClinicalNotification } from '../services/notifications/notificationService';

interface Notification {
  id: string;
  type: 'appointment' | 'payment' | 'report' | 'pharmacy' | 'system' | 'alert';
  title: string;
  description: string;
  time: any;
  isRead: boolean;
}

export function NotificationsPage() {
  const { user, role } = useAuth();
  const [notifications, setNotifications] = useState<Notification[]>([]);
  const [loading, setLoading] = useState(true);

  const mapClinicalToUI = (items: ClinicalNotification[]): Notification[] =>
    items.map((n) => ({
      id: n.id,
      type: n.type,
      title: n.title,
      description: n.description,
      time: n.createdAt,
      isRead: n.isRead,
    }));

  const loadNotifications = useCallback(async () => {
    if (!user) {
      setNotifications([]);
      setLoading(false);
      return;
    }
    try {
      setLoading(true);
      const items = await notificationService.fetchForUser(user.uid, role || 'patient');
      setNotifications(mapClinicalToUI(items));
    } catch (error) {
      console.error('Error loading notifications:', error);
      setNotifications([]);
    } finally {
      setLoading(false);
    }
  }, [user, role]);

  useEffect(() => {
    loadNotifications();
    if (!user) return;
    return notificationService.subscribeFirestore(user.uid, role || 'patient', (items) => {
      setNotifications(mapClinicalToUI(items));
    });
  }, [loadNotifications, user, role]);

  const getIcon = (type: Notification['type']) => {
    switch (type) {
      case 'appointment': return <Calendar size={18} className="text-[var(--color-primary)]" />;
      case 'payment': return <Receipt size={18} className="text-[var(--color-primary)]" />;
      case 'report': return <FileText size={18} className="text-[var(--color-primary)]" />;
      case 'pharmacy': return <CheckCircle2 size={18} className="text-[var(--color-primary)]" />;
      case 'alert': return <AlertCircle size={18} className="text-[var(--color-rose)]" />;
      case 'system': return <Info size={18} className="text-[var(--color-primary)]" />;
      default: return <Bell size={18} className="text-[var(--color-muted)]" />;
    }
  };

  const markAllRead = async () => {
    try {
      await notificationService.markAllRead(user?.uid, role || 'patient');
      setNotifications((prev) => prev.map((n) => ({ ...n, isRead: true })));
    } catch (error) {
      console.error('Error marking all read:', error);
    }
  };

  const deleteNotification = async (id: string) => {
    try {
      await notificationService.deleteNotification(id);
      setNotifications((prev) => prev.filter((n) => n.id !== id));
    } catch (error) {
      console.error('Error deleting notification:', error);
    }
  };

  const deleteAll = async () => {
    if (!confirm('Are you sure you want to delete all notifications?')) return;
    try {
      await Promise.all(notifications.map((n) => notificationService.deleteNotification(n.id)));
      setNotifications([]);
    } catch (error) {
      console.error('Error deleting all notifications:', error);
    }
  };

  const unreadCount = notifications.filter((n) => !n.isRead).length;

  if (loading) {
    return (
      <MedicareWaveLoader
        variant="card"
        text="Loading Notifications..."
        subtitle="Checking your consultation updates and alerts"
        className="my-12 min-h-[320px]"
      />
    );
  }

  const handleUpdateSettings = () => {
    window.dispatchEvent(new CustomEvent('navigate', { detail: 'settings' }));
  };

  const formatTime = (timestamp: any) => {
    if (!timestamp) return 'Just now';
    const date = timestamp.toDate ? timestamp.toDate() : new Date(timestamp);
    const diffInMinutes = Math.floor((Date.now() - date.getTime()) / 60000);
    if (diffInMinutes < 1) return 'Just now';
    if (diffInMinutes < 60) return `${diffInMinutes} min ago`;
    if (diffInMinutes < 1440) return `${Math.floor(diffInMinutes / 60)} hr ago`;
    return date.toLocaleDateString('en-IN', { month: 'short', day: 'numeric' });
  };

  return (
    <div className="max-w-4xl mx-auto space-y-6 lg:space-y-8 animate-fadeIn font-ui">
      <div className="flex flex-col md:flex-row md:items-center justify-between gap-4">
        <div>
          <h1 className="text-3xl font-display font-semibold text-[var(--color-ink)] tracking-tight">
            Notifications
          </h1>
          <p className="text-sm text-[var(--color-muted)] mt-1">
            {unreadCount === 0 ? 'No unread alerts.' : `${unreadCount} unread alert${unreadCount === 1 ? '' : 's'}.`}
          </p>
        </div>

        <div className="flex items-center gap-2.5">
          <button
            type="button"
            onClick={markAllRead}
            disabled={unreadCount === 0}
            className="btn-outline min-h-[44px] px-4 text-xs font-semibold inline-flex items-center gap-2 disabled:opacity-50"
          >
            <CheckCircle2 size={15} /> Mark all read
          </button>
          <button
            type="button"
            onClick={deleteAll}
            disabled={notifications.length === 0}
            aria-label="Delete all notifications"
            className="btn-outline min-w-[44px] min-h-[44px] inline-flex items-center justify-center text-[var(--color-rose)] hover:border-[var(--color-rose)] disabled:opacity-50"
          >
            <Trash2 size={18} />
          </button>
        </div>
      </div>

      <div className="space-y-3">
        {notifications.length === 0 ? (
          <div className="card-olmera p-16 text-center space-y-2">
            <div className="bg-[var(--color-surface-subtle)] border border-[var(--color-line)] w-16 h-16 rounded-2xl flex items-center justify-center mx-auto mb-3 text-[var(--color-muted)]">
              <Bell size={28} />
            </div>
            <h3 className="text-lg font-display font-semibold text-[var(--color-ink)]">No notifications yet</h3>
            <p className="text-sm text-[var(--color-muted)]">
              Updates on appointments, reports, and prescriptions will appear here.
            </p>
          </div>
        ) : (
          notifications.map((n) => (
            <div
              key={n.id}
              className={`card-olmera p-5 flex items-start gap-4 transition-colors ${
                !n.isRead ? 'border-l-4 border-l-[var(--color-primary)] bg-[var(--color-primary-subtle)]/40' : ''
              }`}
            >
              <div className="w-11 h-11 rounded-xl bg-[var(--color-surface-subtle)] border border-[var(--color-line)] flex items-center justify-center shrink-0">
                {getIcon(n.type)}
              </div>

              <div className="flex-1 min-w-0">
                <div className="flex flex-wrap justify-between items-baseline gap-2 mb-1">
                  <h4
                    className={`text-base font-semibold truncate ${
                      !n.isRead ? 'text-[var(--color-ink)]' : 'text-[var(--color-muted)]'
                    }`}
                  >
                    {n.title}
                  </h4>
                  <span className="text-xs text-[var(--color-muted)] inline-flex items-center gap-1 whitespace-nowrap">
                    <Clock size={12} /> {formatTime(n.time)}
                  </span>
                </div>
                <p className="text-sm text-[var(--color-muted)] leading-relaxed">{n.description}</p>

                <div className="mt-3 flex items-center gap-3">
                  <button
                    type="button"
                    onClick={() => deleteNotification(n.id)}
                    className="text-xs font-semibold text-[var(--color-rose)] hover:underline min-h-[36px]"
                  >
                    Dismiss
                  </button>
                </div>
              </div>
            </div>
          ))
        )}
      </div>

      <div className="card-olmera p-6 sm:p-8 bg-[var(--color-primary)] text-white border-transparent">
        <div className="flex flex-col md:flex-row items-center gap-6">
          <div className="w-14 h-14 bg-white/15 rounded-2xl flex items-center justify-center shrink-0">
            <Settings size={26} className="text-white" />
          </div>
          <div className="flex-1 text-center md:text-left">
            <h3 className="text-xl font-display font-semibold mb-1">Notification Preferences</h3>
            <p className="text-[var(--color-mist)] text-sm leading-relaxed">
              Manage email, SMS, and push reminder settings from System Configurations.
            </p>
          </div>
          <button
            type="button"
            onClick={handleUpdateSettings}
            className="min-h-[44px] px-6 py-2.5 rounded-xl bg-white text-[var(--color-primary)] hover:bg-[var(--color-surface-subtle)] text-sm font-semibold whitespace-nowrap transition-colors"
          >
            Update Settings
          </button>
        </div>
      </div>
    </div>
  );
}
