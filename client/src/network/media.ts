import { ExternalE2EEKeyProvider, Room, RoomEvent, type RoomOptions } from 'livekit-client';
import MediaWorker from 'livekit-client/e2ee-worker?worker';

export async function mediaRoom(key?: string, options: Partial<RoomOptions> = {}) {
  if (!key) return new Room(options);
  const keyProvider = new ExternalE2EEKeyProvider();
  await keyProvider.setKey(key);
  const worker = new MediaWorker();
  try {
    const room = new Room({ ...options, encryption: { keyProvider, worker } });
    room.once(RoomEvent.Disconnected, () => worker.terminate());
    await room.setE2EEEnabled(true);
    return room;
  } catch (error) {
    worker.terminate();
    throw error;
  }
}
