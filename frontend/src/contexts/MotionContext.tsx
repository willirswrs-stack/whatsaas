'use client';

import React, { createContext, useContext, useEffect, useState } from 'react';

// Movimento da interface (redesign): animações curtas e com propósito.
// O botão "Pausar movimento" congela as animações via classe no <body>
// (body.motion-off no globals.css) e o sistema operacional é respeitado:
// quem usa "reduzir movimento" já abre com o movimento pausado.
interface MotionContextType {
    motionOn: boolean;
    toggleMotion: () => void;
}

const MotionContext = createContext<MotionContextType>({
    motionOn: true,
    toggleMotion: () => { },
});

export const useMotion = () => useContext(MotionContext);

const STORAGE_KEY = 'whatsaas-motion';

export function MotionProvider({ children }: { children: React.ReactNode }) {
    const [motionOn, setMotionOn] = useState(true);
    const [ready, setReady] = useState(false);

    useEffect(() => {
        const stored = localStorage.getItem(STORAGE_KEY);
        if (stored !== null) {
            setMotionOn(stored === 'on');
        } else if (window.matchMedia('(prefers-reduced-motion: reduce)').matches) {
            setMotionOn(false);
        }
        setReady(true);
    }, []);

    useEffect(() => {
        if (!ready) return;
        document.body.classList.toggle('motion-off', !motionOn);
        localStorage.setItem(STORAGE_KEY, motionOn ? 'on' : 'off');
    }, [motionOn, ready]);

    return (
        <MotionContext.Provider value={{ motionOn, toggleMotion: () => setMotionOn(v => !v) }}>
            {children}
        </MotionContext.Provider>
    );
}
