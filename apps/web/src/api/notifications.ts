import { request } from "./client";

export const notificationChangedEvent = "superpm:notifications-changed";

export interface SystemNotification {
  id: number;
  channel: string;
  version: string;
  releasedAt: string;
  notes: string;
  createdAt: string;
  readAt: string | null;
}

export interface NotificationListResult {
  items: SystemNotification[];
  unreadCount: number;
}

export interface NotificationUnreadCount {
  unreadCount: number;
}

export function fetchNotifications() {
  return request<NotificationListResult>("/notifications");
}

export function fetchNotificationUnreadCount() {
  return request<NotificationUnreadCount>("/notifications/unread-count");
}

export function markNotificationRead(id: number) {
  return request<NotificationUnreadCount>("/notifications/" + id + "/read", {
    method: "PATCH",
  }).then((result) => {
    publishNotificationChange();
    return result;
  });
}

export function markAllNotificationsRead() {
  return request<NotificationUnreadCount>("/notifications/read-all", {
    method: "POST",
  }).then((result) => {
    publishNotificationChange();
    return result;
  });
}

function publishNotificationChange() {
  if (typeof window !== "undefined")
    window.dispatchEvent(new Event(notificationChangedEvent));
}
