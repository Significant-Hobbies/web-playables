import { useEffect } from 'react';
import { useParams } from 'react-router-dom';

import { recordGameStep } from '@/lib/game-funnel';
import GameClient from '@/components/GameClient';

export default function GamePage() {
  const { id } = useParams();
  useEffect(() => {
    recordGameStep('play_opened');
  }, []);
  return <GameClient initialGameId={id} />;
}
