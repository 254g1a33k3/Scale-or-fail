import { HostDashboard } from './components/HostDashboard';
import { StudentPortal } from './components/StudentPortal';

export default function App() {
  const params = new URLSearchParams(window.location.search);
  const mode = params.get('mode');
  const room = params.get('room') || '';

  if (mode === 'student') {
    return <StudentPortal initialRoomCode={room} />;
  }

  return <HostDashboard />;
}
