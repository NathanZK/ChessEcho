'use client';

import React, { useEffect, useState } from 'react';

import { fetchDesktopEngineStatus } from '@/services/api';

/**
 * The desktop build's notice, on every page, that the chess engine did not start. It asks once per page load and
 * shows nothing when the engine is available or the question cannot be answered.
 */
export function EngineNotice() {
  // undefined: no notice; a string: the backend's reason, possibly empty.
  const [reason, setReason] = useState<string>();
  useEffect(() => {
    let active = true;
    void fetchDesktopEngineStatus().then((engine) => {
      if (active && engine && !engine.available) setReason(engine.message ?? '');
    });
    return () => {
      active = false;
    };
  }, []);

  if (reason === undefined) return null;
  return (
    <div role="alert" className="border-b border-error-container bg-error-container/20 px-4 py-2 text-center text-caption text-error">
      The chess engine could not be started, so analysis is unavailable. {reason}
    </div>
  );
}
