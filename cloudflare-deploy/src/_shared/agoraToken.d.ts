export function issueRoomVoiceToken(input: {
  appId: string;
  appCertificate: string;
  roomId: string;
  userId: number;
  memberRole: 'player' | 'spectator';
}): Promise<{
  appId: string;
  channel: string;
  uid: number;
  role: 'publisher' | 'subscriber';
  canSpeak: boolean;
  token: string;
  expiresAt: number;
}>;
