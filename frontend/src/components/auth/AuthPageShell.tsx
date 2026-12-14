import React from 'react';
import { Link } from 'react-router-dom';
import { ThemeToggle } from '@/components/common';

import '@/styles/public.css';

export interface AuthPageShellProps {
  /** 'wide' for signup selector, 'medium' for 2-card Welcome panel, 'narrow' for credential forms */
  width?: 'wide' | 'medium' | 'narrow';
  children: React.ReactNode;
}

const widthClassMap: Record<NonNullable<AuthPageShellProps['width']>, string> = {
  wide: 'max-w-[48rem]',
  medium: 'max-w-[38rem]',
  narrow: 'max-w-[28rem]',
};

export const AuthPageShell: React.FC<AuthPageShellProps> = ({
  width = 'narrow',
  children,
}) => {
  return (
    <div className="auth-shell flex flex-col justify-between selection:bg-[#0070BA] selection:text-white relative overflow-x-hidden antialiased py-3 sm:py-5 px-4 sm:px-6">


      <header className="max-w-5xl mx-auto w-full flex items-center justify-between pb-3 relative z-10">
        <Link to="/" className="public-logo">
          <img src="/devflow-symbol.jpg" alt="" />DevFlow
        </Link>
        <div className="flex items-center gap-2.5">
          <ThemeToggle />
          <Link
            to="/"
            className="text-xs font-medium text-slate-400 hover:text-white transition-colors"
          >
            Home
          </Link>
        </div>
      </header>

      <main
        className={`w-full relative z-10 my-auto transition-all duration-300 mx-auto ${widthClassMap[width]}`}
      >
        <div className="auth-card">
          {children}
        </div>
      </main>

      <div className="h-6 relative z-10" />
    </div>
  );
};

export default AuthPageShell;
