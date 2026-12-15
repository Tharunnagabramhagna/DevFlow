import React, { useState, useEffect, useMemo, useRef } from 'react';
import { useNavigate } from 'react-router-dom';
import {
  Search,
  Bot,
  LayoutDashboard,
  FolderGit2,
  CheckCircle2,
  GitBranch,
  Sparkles,
  CreditCard,
  Settings,
  PlusCircle,
  FileText,
  ExternalLink,
  CornerDownLeft,
  ShieldCheck,
  Zap,
} from 'lucide-react';
import { devFlowApi } from '@/services/api';
import { useAuth } from '@/contexts/AuthContext';
import { Project, Milestone, PayPalInvoice } from '@/types';
import { cn } from '@/utils/cn';

export interface CommandPaletteProps {
  isOpen: boolean;
  onClose: () => void;
  onOpenCreateProject?: () => void;
  onOpenCreateMilestone?: () => void;
}

interface CommandItem {
  id: string;
  category: 'Pages' | 'Actions' | 'Projects' | 'Milestones' | 'Invoices';
  title: string;
  subtitle?: string;
  icon: React.ElementType;
  badge?: string;
  badgeColor?: 'lavender' | 'blue' | 'mint' | 'peach' | 'yellow' | 'neutral';
  action: () => void;
}

export const CommandPalette: React.FC<CommandPaletteProps> = ({
  isOpen,
  onClose,
  onOpenCreateProject,
  onOpenCreateMilestone,
}) => {
  const navigate = useNavigate();
  const { isClient, isDeveloper, isGuest } = useAuth();
  const inputRef = useRef<HTMLInputElement>(null);
  const [query, setQuery] = useState('');
  const [selectedIndex, setSelectedIndex] = useState(0);

  const [projects, setProjects] = useState<Project[]>([]);
  const [milestones, setMilestones] = useState<Milestone[]>([]);
  const [invoices, setInvoices] = useState<PayPalInvoice[]>([]);

  useEffect(() => {
    if (isOpen) {
      Promise.all([
        devFlowApi.getProjects(),
        devFlowApi.getMilestones(),
        devFlowApi.getInvoices(),
      ]).then(([pRes, mRes, iRes]) => {
        setProjects(pRes.data);
        setMilestones(mRes.data);
        setInvoices(iRes.data.map((item) => item.invoice));
      });
      setQuery('');
      setSelectedIndex(0);
      setTimeout(() => inputRef.current?.focus(), 50);
    }
  }, [isOpen]);

  // Static commands filtered by active role and guest restrictions
  const staticItems: CommandItem[] = useMemo(() => {
    const items: CommandItem[] = [
      {
        id: 'nav-dashboard',
        category: 'Pages',
        title: 'Dashboard Overview',
        subtitle: isClient
          ? 'Client overview, milestone progress and escrow telemetry'
          : 'Developer telemetry, verification confidence and payouts',
        icon: LayoutDashboard,
        action: () => {
          navigate('/dashboard');
          onClose();
        },
      },
      {
        id: 'nav-projects',
        category: 'Pages',
        title: 'Projects Directory',
        subtitle: 'Inspect repositories, allocations & milestones',
        icon: FolderGit2,
        action: () => {
          navigate('/projects');
          onClose();
        },
      },
      {
        id: 'nav-milestones',
        category: 'Pages',
        title: 'Milestone Deliverables',
        subtitle: 'Review requirements and approval statuses',
        icon: CheckCircle2,
        action: () => {
          navigate('/milestones');
          onClose();
        },
      },
      {
        id: 'nav-evidence',
        category: 'Pages',
        title: isClient ? 'Evidence Review' : 'GitHub Evidence Audit',
        subtitle: 'Verify commit SHAs, PR diffs & author signoffs',
        icon: GitBranch,
        action: () => {
          navigate('/evidence');
          onClose();
        },
      },
    ];

    if (isClient) {
      items.push(
        {
          id: 'nav-approvals',
          category: 'Pages',
          title: 'Approvals Queue',
          subtitle: 'Human-in-the-loop milestone review & sign-off',
          icon: ShieldCheck,
          badge: 'Client',
          badgeColor: 'blue',
          action: () => {
            navigate('/milestone-verification');
            onClose();
          },
        },
        {
          id: 'nav-invoices',
          category: 'Pages',
          title: 'Invoices & Sandbox Settlement',
          subtitle: 'Review PayPal invoices and authorize escrow settlement',
          icon: FileText,
          badge: 'PayPal',
          badgeColor: 'blue',
          action: () => {
            navigate('/invoices');
            onClose();
          },
        }
      );
    }

    if (isDeveloper) {
      items.push(
        {
          id: 'nav-verification',
          category: 'Pages',
          title: 'AI Verification Intelligence',
          subtitle: 'Explainable requirements validation & code scoring',
          icon: Sparkles,
          badge: 'AI Engine',
          badgeColor: 'lavender',
          action: () => {
            navigate('/verification');
            onClose();
          },
        },
        {
          id: 'nav-integrations',
          category: 'Pages',
          title: 'Repository & AI Integrations',
          subtitle: 'GitHub repositories, webhooks & provider telemetry',
          icon: Zap,
          action: () => {
            navigate('/integrations');
            onClose();
          },
        }
      );
    }

    items.push(
      {
        id: 'nav-payments',
        category: 'Pages',
        title: isClient ? 'Payments & Settlement History' : 'Payment Tracking',
        subtitle: 'Transaction ledger, settlement history & receipts',
        icon: CreditCard,
        badge: 'PayPal',
        badgeColor: 'blue',
        action: () => {
          navigate('/payments');
          onClose();
        },
      },
        {
          id: 'nav-ai-chat',
          category: 'Pages',
          title: 'AI Chat Assistant',
          subtitle: 'Read-only Gemini workspace chat and session key status',
          icon: Bot,
          badge: 'Gemini',
          badgeColor: 'blue',
          action: () => {
            navigate('/ai-chat');
            onClose();
          },
        },
        {
          id: 'nav-settings',
          category: 'Pages',
          title: 'Platform Settings',
        subtitle: 'Workspace preferences & account security',
        icon: Settings,
        action: () => {
          navigate('/settings');
          onClose();
        },
      }
    );

    if (!isGuest) {
      items.push(
        {
          id: 'act-new-project',
          category: 'Actions',
          title: 'Create New Project',
          subtitle: 'Register GitHub repo and set milestone budget',
          icon: PlusCircle,
          badge: 'Action',
          badgeColor: 'mint',
          action: () => {
            onClose();
            if (onOpenCreateProject) {
              onOpenCreateProject();
            } else {
              navigate('/projects');
            }
          },
        },
        {
          id: 'act-new-milestone',
          category: 'Actions',
          title: 'Add Deliverable Milestone',
          subtitle: 'Define criteria and set settlement payout',
          icon: PlusCircle,
          badge: 'Action',
          badgeColor: 'yellow',
          action: () => {
            onClose();
            if (onOpenCreateMilestone) {
              onOpenCreateMilestone();
            } else {
              navigate('/milestones');
            }
          },
        }
      );
    }

    items.push({
      id: 'act-sandbox-dash',
      category: 'Actions',
      title: 'Open PayPal Developer Dashboard',
      subtitle: 'External link to PayPal developer portal',
      icon: ExternalLink,
      action: () => {
        window.open('https://developer.paypal.com/dashboard/', '_blank');
        onClose();
      },
    });

    return items;
  }, [isClient, isDeveloper, isGuest, navigate, onClose, onOpenCreateProject, onOpenCreateMilestone]);

  // Dynamic commands from active data
  const dynamicItems: CommandItem[] = useMemo(() => {
    const list: CommandItem[] = [];

    // Projects
    projects.forEach((p) => {
      list.push({
        id: `proj-${p.id}`,
        category: 'Projects',
        title: p.name,
        subtitle: `${p.githubRepo} • $${p.totalBudget.toLocaleString()} ${p.currency}`,
        icon: FolderGit2,
        badge: `${p.completedMilestonesCount}/${p.milestonesCount} done`,
        badgeColor: 'mint',
        action: () => {
          navigate('/projects');
          onClose();
        },
      });
    });

    // Milestones
    milestones.forEach((m) => {
      list.push({
        id: `ms-${m.id}`,
        category: 'Milestones',
        title: m.title,
        subtitle: `Due ${m.dueDate} • $${m.amount.toLocaleString()} ${m.currency}`,
        icon: CheckCircle2,
        badge: m.status.replace('_', ' '),
        badgeColor: m.status === 'paid' ? 'mint' : m.status.includes('ai') ? 'lavender' : 'yellow',
        action: () => {
          navigate('/milestones');
          onClose();
        },
      });
    });

    // Invoices (Client-only)
    if (isClient) {
      invoices.forEach((inv) => {
        list.push({
          id: `inv-${inv.id}`,
          category: 'Invoices',
          title: `Invoice ${inv.invoiceNumber}`,
          subtitle: `Recipient: ${inv.recipientName} • $${inv.amount.toLocaleString()} ${inv.currency}`,
          icon: FileText,
          badge: inv.status,
          badgeColor: inv.status === 'PAID' ? 'mint' : inv.status === 'SENT' ? 'blue' : 'yellow',
          action: () => {
            navigate('/invoices');
            onClose();
          },
        });
      });
    }

    return list;
  }, [projects, milestones, invoices, isClient, navigate, onClose]);

  const allItems = useMemo(() => [...staticItems, ...dynamicItems], [staticItems, dynamicItems]);

  const filteredItems = useMemo(() => {
    if (!query.trim()) return allItems.slice(0, 10);
    const q = query.toLowerCase();
    return allItems.filter(
      (item) =>
        item.title.toLowerCase().includes(q) ||
        (item.subtitle && item.subtitle.toLowerCase().includes(q)) ||
        item.category.toLowerCase().includes(q)
    );
  }, [allItems, query]);

  // Keyboard navigation inside list
  useEffect(() => {
    setSelectedIndex(0);
  }, [query]);

  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      if (!isOpen) return;

      if (e.key === 'ArrowDown') {
        e.preventDefault();
        setSelectedIndex((prev) => (prev < filteredItems.length - 1 ? prev + 1 : 0));
      } else if (e.key === 'ArrowUp') {
        e.preventDefault();
        setSelectedIndex((prev) => (prev > 0 ? prev - 1 : filteredItems.length - 1));
      } else if (e.key === 'Enter') {
        e.preventDefault();
        if (filteredItems[selectedIndex]) {
          filteredItems[selectedIndex].action();
        }
      } else if (e.key === 'Escape') {
        e.preventDefault();
        onClose();
      }
    };

    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [isOpen, filteredItems, selectedIndex, onClose]);

  if (!isOpen) return null;

  return (
    <div className="fixed inset-0 z-50 flex items-start justify-center pt-16 sm:pt-24 px-4">
      {/* Backdrop */}
      <div
        className="fixed inset-0 bg-slate-950/40 dark:bg-black/65 backdrop-blur-md transition-opacity duration-200"
        onClick={onClose}
        aria-hidden="true"
      />

      {/* Palette Container */}
      <div
        role="dialog"
        aria-modal="true"
        className="relative w-full max-w-3xl backdrop-blur-2xl bg-white/95 dark:bg-[#0F172A]/90 rounded-2xl shadow-2xl border border-white/80 dark:border-white/15 z-10 overflow-hidden transform transition-all animate-in fade-in zoom-in-95 duration-150"
      >
        {/* Search Input Bar */}
        <div className="flex items-center px-5 py-4 border-b border-slate-200/70 dark:border-white/10 bg-transparent">
          <Search className="w-5 h-5 text-slate-400 shrink-0 mr-3.5" />
          <input
            ref={inputRef}
            type="text"
            placeholder="Search pages, projects, milestones, invoices, or actions... (Esc to close)"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            className="w-full bg-transparent font-sans text-base sm:text-lg text-slate-900 dark:text-white placeholder:text-slate-400 focus:outline-none"
          />
          {query && (
            <button
              onClick={() => setQuery('')}
              className="text-xs text-slate-500 hover:text-slate-900 dark:hover:text-white px-2 py-1 rounded-lg bg-slate-100 dark:bg-white/10 transition-colors"
            >
              Clear
            </button>
          )}
        </div>

        {/* Results List */}
        <div className="max-h-[60vh] overflow-y-auto p-2 divide-y divide-transparent">
          {filteredItems.length === 0 ? (
            <div className="text-center py-10 px-4">
              <p className="text-sm font-semibold text-slate-900 dark:text-white">No matching results found</p>
              <p className="text-xs text-slate-500 dark:text-slate-400 mt-1">
                Try searching for a different keyword like "payments", "milestone", or a commit SHA.
              </p>
            </div>
          ) : (
            filteredItems.map((item, idx) => {
              const isSelected = idx === selectedIndex;
              const Icon = item.icon;
              return (
                <div
                  key={item.id}
                  onClick={item.action}
                  onMouseEnter={() => setSelectedIndex(idx)}
                  className={cn(
                    'flex items-center justify-between px-3.5 py-2.5 rounded-xl cursor-pointer transition-all duration-150',
                    isSelected
                      ? 'bg-blue-500/15 dark:bg-blue-600/25 text-blue-700 dark:text-blue-300 border border-blue-500/20 dark:border-blue-400/30 backdrop-blur-sm'
                      : 'hover:bg-slate-100/70 dark:hover:bg-white/5 text-slate-800 dark:text-slate-200 border border-transparent'
                  )}
                >
                  <div className="flex items-center gap-3 min-w-0">
                    <div
                      className={cn(
                        'w-8 h-8 rounded-lg flex items-center justify-center shrink-0 transition-colors',
                        isSelected
                          ? 'bg-blue-500/20 dark:bg-blue-500/30 text-blue-600 dark:text-blue-300'
                          : 'bg-slate-100 dark:bg-white/10 text-slate-500 dark:text-slate-400'
                      )}
                    >
                      <Icon className="w-4 h-4" />
                    </div>
                    <div className="min-w-0">
                      <div className="flex items-center gap-2">
                        <span className="font-heading text-sm font-semibold truncate leading-tight">
                          {item.title}
                        </span>
                        {item.badge && (
                          <span
                            className={cn(
                              'text-[10px] font-sans font-semibold px-2 py-0.5 rounded-full uppercase tracking-wider backdrop-blur-xs',
                              item.badgeColor === 'lavender' && 'bg-purple-500/10 text-purple-700 dark:text-purple-300 border border-purple-500/30',
                              item.badgeColor === 'blue' && 'bg-blue-500/10 text-blue-700 dark:text-blue-400 border border-blue-500/30',
                              item.badgeColor === 'mint' && 'bg-emerald-500/10 text-emerald-700 dark:text-emerald-400 border border-emerald-500/30',
                              item.badgeColor === 'peach' && 'bg-orange-500/10 text-orange-700 dark:text-orange-400 border border-orange-500/30',
                              item.badgeColor === 'yellow' && 'bg-amber-500/10 text-amber-700 dark:text-amber-400 border border-amber-500/30',
                              (!item.badgeColor || item.badgeColor === 'neutral') &&
                                'bg-slate-100 dark:bg-white/10 text-slate-600 dark:text-slate-400 border border-slate-200 dark:border-white/10'
                            )}
                          >
                            {item.badge}
                          </span>
                        )}
                      </div>
                      {item.subtitle && (
                        <p className="text-xs font-sans tabular-nums text-slate-500 dark:text-slate-400 truncate mt-0.5">{item.subtitle}</p>
                      )}
                    </div>
                  </div>

                  <div className="flex items-center gap-2 shrink-0 ml-3">
                    <span className="text-[11px] font-medium text-slate-400 dark:text-slate-500 hidden sm:inline">
                      {item.category}
                    </span>
                    {isSelected && <CornerDownLeft className="w-3.5 h-3.5 text-blue-600 dark:text-blue-400" />}
                  </div>
                </div>
              );
            })
          )}
        </div>

        {/* Footer shortcuts helper */}
        <div className="px-4 py-2.5 bg-slate-50/80 dark:bg-white/5 border-t border-slate-200/70 dark:border-white/10 flex items-center justify-between text-[11px] text-slate-500 dark:text-slate-400 backdrop-blur-md">
          <div className="flex items-center gap-3">
            <span className="flex items-center gap-1">
              <kbd className="px-1.5 py-0.5 rounded bg-white dark:bg-white/10 border border-slate-200 dark:border-white/10 text-[10px] font-mono shadow-xs text-slate-700 dark:text-slate-300">
                ↑
              </kbd>
              <kbd className="px-1.5 py-0.5 rounded bg-white dark:bg-white/10 border border-slate-200 dark:border-white/10 text-[10px] font-mono shadow-xs text-slate-700 dark:text-slate-300">
                ↓
              </kbd>
              Navigate
            </span>
            <span className="flex items-center gap-1">
              <kbd className="px-1.5 py-0.5 rounded bg-white dark:bg-white/10 border border-slate-200 dark:border-white/10 text-[10px] font-mono shadow-xs text-slate-700 dark:text-slate-300">
                ↵
              </kbd>
              Select
            </span>
            <span className="flex items-center gap-1">
              <kbd className="px-1.5 py-0.5 rounded bg-white dark:bg-white/10 border border-slate-200 dark:border-white/10 text-[10px] font-mono shadow-xs text-slate-700 dark:text-slate-300">
                esc
              </kbd>
              Close
            </span>
          </div>
          <span className="font-medium text-slate-700 dark:text-slate-300 hidden sm:inline">DevFlow Quick Navigator</span>
        </div>
      </div>
    </div>
  );
};
