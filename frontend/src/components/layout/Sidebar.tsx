import { useEffect, useRef } from 'react';
import { Link, useLocation, useNavigate } from 'react-router-dom';
import {
  Bell, Bot, Briefcase, BarChart3, CircleCheck, ClipboardList, CreditCard,
  FileBadge2, FileCode, FileText, FolderKanban, GitBranch, LayoutDashboard, LogOut, Menu,
  Moon, PanelLeftClose, PanelLeftOpen, Plug, Settings, ShieldCheck, Sparkles, Sun,
  UserCheck, UserSearch, X, type LucideIcon,
} from 'lucide-react';
import { useSidebar } from '@/contexts/SidebarContext';
import { useAuth } from '@/contexts/AuthContext';
import { useTheme } from '@/contexts/ThemeContext';
import './workspace.css';

type Entry = [path: string, name: string, icon: LucideIcon];

export function Sidebar() {
  const { isSidebarCollapsed: collapsed, toggleSidebar, isMobileOpen, closeMobileSidebar } = useSidebar();
  const { user, isGuest, isClient, logout } = useAuth();
  const { isDark, toggleTheme } = useTheme();
  const { pathname, search } = useLocation();
  const navigate = useNavigate();
  const close = useRef<HTMLButtonElement>(null);
  const role = isClient ? 'Client' : 'Developer';
  const name = user?.name || user?.email || role + (isGuest ? ' demo' : '');
  const initials = name.split(/\s+/).map((part) => part[0]).slice(0, 2).join('').toUpperCase();

  useEffect(() => {
    if (!isMobileOpen) return;
    const previous = document.activeElement;
    const desktop = window.matchMedia('(min-width: 1024px)');
    function escape(e: KeyboardEvent) {
      if (e.key === 'Escape') closeMobileSidebar();
    }
    close.current?.focus();
    document.addEventListener('keydown', escape);
    desktop.addEventListener('change', closeMobileSidebar);
    return () => {
      document.removeEventListener('keydown', escape);
      desktop.removeEventListener('change', closeMobileSidebar);
      if (previous instanceof HTMLElement) previous.focus();
    };
  }, [isMobileOpen, closeMobileSidebar]);

  const workspace: Entry[] = isGuest
    ? [['/dashboard', 'Dashboard', LayoutDashboard], ['/projects', 'My projects', FolderKanban]]
    : [['/dashboard', 'Projects', FolderKanban], ['/overview', 'Overview', LayoutDashboard],
       ['/repository-projects', 'Repositories', GitBranch]];
  const delivery: Entry[] = isGuest
    ? [
        ['/milestones', 'Milestones', CircleCheck],
        ['/evidence', isClient ? 'Evidence review' : 'Submit evidence', FileCode],
        ['/agents', 'AI verification agents', Sparkles],
        ['/verification', 'Verification results', ShieldCheck],
        ['/invoices', isClient ? 'Invoices' : 'Invoices / earnings', FileText],
        ['/payments', isClient ? 'Payments' : 'Payments / payouts', CreditCard],
      ]
    : [
        ['/milestones', 'Milestones', CircleCheck],
        [isClient ? '/milestones?status=review' : '/milestones?status=active', isClient ? 'Evidence review' : 'Submit evidence', FileCode],
      ];
  const marketplace: Entry[] = isClient
    ? [['/find-developers', 'Find developers', UserSearch], ['/talent-pipeline', 'Talent pipeline', UserCheck]]
    : [['/career-profile', 'Resume studio', FileBadge2], ['/opportunities', 'Find opportunities', Briefcase],
       ['/my-applications', 'My applications', ClipboardList]];
  const tools: Entry[] = [
    [isClient ? '/analytics/financial' : '/analytics/development', isClient ? 'Financial analytics' : 'Development analytics', BarChart3],
    ['/ai-chat', 'AI Chat', Bot],
    ['/notifications', 'Notifications', Bell], ['/integrations', 'Integrations', Plug], ['/settings', 'Settings', Settings],
  ];

  function entry([path, label, Icon]: Entry) {
    const cleanPath = path.split('?')[0];
    const hasStatusQuery = Boolean(search && new URLSearchParams(search).has('status'));
    const current = path.includes('?')
      ? pathname + (search || '') === path
      : ((pathname === cleanPath && !(cleanPath === '/milestones' && hasStatusQuery)) ||
          pathname.startsWith(cleanPath + '/') ||
          (cleanPath === '/dashboard' && !isGuest && /^\/(delivery|projects)(\/|$)/.test(pathname)) ||
          (cleanPath.startsWith('/analytics') && pathname === '/analytics') ||
          (cleanPath === '/verification' && pathname === '/milestone-verification'));
    return (
      <Link key={label} to={path} aria-current={current ? 'page' : undefined} title={label}
        aria-label={label} onClick={closeMobileSidebar}>
        <Icon /><span>{label}</span>
      </Link>
    );
  }
  const themeLabel = isDark ? 'Light mode' : 'Dark mode';
  const signOut = isGuest ? 'Exit guest mode' : 'Sign out';
  return (
    <nav aria-label="Workspace" className={'ws-nav' + (collapsed ? ' compact' : '') + (isMobileOpen ? ' open' : '')}>
      <div className="ws-brand">
        <Link to="/" aria-label="DevFlow home" onClick={closeMobileSidebar}>
          <img src="/devflow-symbol.jpg" width="34" height="34" alt="" /><span>DevFlow</span>
        </Link>
        <button className="ws-collapse" aria-label={collapsed ? 'Expand sidebar' : 'Collapse sidebar'} onClick={toggleSidebar}>
          {collapsed ? <PanelLeftOpen /> : <PanelLeftClose />}
        </button>
        <button className="ws-close" ref={close} onClick={closeMobileSidebar} aria-label="Close navigation"><X /></button>
      </div>
      <div className="ws-links">
        <section><h2>Workspace</h2>{workspace.map(entry)}</section>
        <section><h2>Delivery</h2>{delivery.map(entry)}</section>
        <section><h2>Marketplace</h2>{marketplace.map(entry)}</section>
        <section><h2>Tools</h2>{tools.map(entry)}</section>
      </div>
      <button className="ws-theme" title={themeLabel} aria-label={themeLabel} onClick={toggleTheme}>
        {isDark ? <Sun /> : <Moon />}<span>{themeLabel}</span>
      </button>
      <div className="ws-user">
        <b>{initials}</b>
        <span>{name}<small>{isGuest ? 'Demo · ' : ''}{role}</small></span>
        <button title={signOut} aria-label={signOut} onClick={async () => {
          await logout();
          navigate(isClient ? '/login/client' : '/login/developer', { replace: true });
        }}><LogOut /></button>
      </div>
    </nav>
  );
}

export const MobileMenuTrigger = ({ onClick }: { onClick: () => void }) => (
  <button className="lg:hidden p-2" aria-label="Open navigation" onClick={onClick}><Menu size={20} /></button>
);

export default Sidebar;
