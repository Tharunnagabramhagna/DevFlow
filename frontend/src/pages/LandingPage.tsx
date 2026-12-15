import { useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import { ArrowRight, Check, FileCheck2, FileText, GitPullRequest, Menu, MessageSquare, Paperclip, X } from 'lucide-react';
import { ThemeToggle } from '@/components/common';
import { useAuth } from '@/contexts/AuthContext';
import '../styles/public.css';

const sections = [
  ['preview', 'Preview'], ['how-it-works', 'How it works'], ['features', 'Features'], ['trust', 'Review controls'],
];
const steps = [
  { icon: FileText, title: 'Agree on the milestone', text: 'Set acceptance criteria, a due date and an amount in the project currency. Invite your developer by email address.' },
  { icon: GitPullRequest, title: 'Submit a revision', text: 'Save delivery notes, links or commit references. Each submission keeps a snapshot of the evidence and agreed terms.' },
  { icon: FileCheck2, title: 'Review the work', text: 'Request changes with feedback or approve the latest revision. Approval unlocks an internal invoice preview.' },
];

function DeliveryExample() {
  const [approved, setApproved] = useState(true);
  return (
    <section id="preview" tabIndex={-1} aria-label="Sample review" className="sample-stage">
      <div className="sample-card">
        <div className="sample-line"><span>Atlas Storefront</span><small>Demo project</small></div>
        <h2>Checkout accessibility</h2>
        <div className="sample-tabs" role="group" aria-label="Sample revisions">
          {[1, 2].map(number => (
            <button key={number} aria-pressed={approved === (number === 2)}
              onClick={() => setApproved(number === 2)}>Revision {number}</button>
          ))}
        </div>
        <div aria-live="polite">
          <p><Paperclip /> Accessibility walkthrough</p>
          {approved && <p><FileCheck2 /> Keyboard test report</p>}
          <div className={'sample-result' + (approved ? '' : ' pending')}>
            <strong>{approved ? <Check /> : <MessageSquare />}{approved ? 'Approved by Maya Chen' : 'Changes requested'}</strong>
            {approved ? 'Revision 2 · All criteria reviewed' : 'Please include the keyboard-only test results.'}
          </div>
          <div className="sample-line">
            <span>Invoice preview <small>{approved ? 'Not sent' : 'Locked'}</small></span>
            <strong>EUR 2,450.75</strong>
          </div>
        </div>
      </div>
    </section>
  );
}

export function LandingPage() {
  const { hasSession } = useAuth();
  const [open, setOpen] = useState(false);
  const menu = useRef<HTMLButtonElement>(null);
  return (
    <div className="public-site" onKeyDown={event => {
      if (open && event.key === 'Escape') {
        setOpen(false);
        menu.current?.focus();
      }
    }}>
      <header className="public-nav">
        <div className="public-width">
          <Link className="public-logo" to="/"><img src="/devflow-symbol.jpg" alt="" />DevFlow</Link>
          <button className="public-menu" ref={menu} aria-expanded={open} aria-controls="site-nav"
            aria-label={open ? 'Close menu' : 'Open menu'} onClick={() => setOpen(!open)}>
            {open ? <X /> : <Menu />}
          </button>
          <nav id="site-nav" aria-label="Product" className={open ? 'is-open' : ''}>
            {sections.map(([id, label]) => (
              <button key={id} onClick={() => {
                setOpen(false);
                const section = document.getElementById(id);
                section?.focus({ preventScroll: true });
                section?.scrollIntoView();
              }}>{label}</button>
            ))}
            <Link to="/signup">Register</Link>
          </nav>
          <ThemeToggle />
          <Link to={hasSession ? '/dashboard' : '/login'}>{hasSession ? 'Workspace' : 'Sign in'}</Link>
        </div>
      </header>
      <main className="public-width">
        <div className="public-hero">
          <div>
            <h1>From code to <em>client approval.</em></h1>
            <p>Give every milestone a clear finish. Share evidence, follow feedback across revisions and see exactly what the client approved.</p>
            <div className="public-actions">
              <Link className="public-primary" to={hasSession ? '/dashboard' : '/get-started'}>
                {hasSession ? 'Open workspace' : 'Get started'} <ArrowRight />
              </Link>
              {!hasSession && <Link to="/guest/client">Explore client demo</Link>}
            </div>
          </div>
          <DeliveryExample />
        </div>
        <section id="how-it-works" tabIndex={-1} className="public-block">
          <h2>How delivery works</h2>
          <div className="public-steps">
            {steps.map(({ icon: Icon, title, text }) => (
              <article key={title}><Icon /><h3>{title}</h3><p>{text}</p></article>
            ))}
          </div>
        </section>
        <section id="features" tabIndex={-1} className="public-block">
          <h2>One project, two perspectives</h2>
          <div className="public-roles">
            <Link to="/login/client"><strong>Client workspace <ArrowRight /></strong>Define scope, compare revisions and review the approved amount.</Link>
            <Link to="/login/developer"><strong>Developer workspace <ArrowRight /></strong>Join projects, build an evidence record and respond to feedback.</Link>
          </div>
        </section>
        <section id="trust" tabIndex={-1} className="public-block">
          <h2>Who makes the decision?</h2>
          <p>Only the project client can approve a submission. On supported devices, an optional summary helps you read delivery notes. You can always review the original evidence.</p>
          <p>Invoice previews are read-only. Sending invoices and collecting payments are disabled in this release.</p>
        </section>
      </main>
      <footer className="public-width">
        <strong>DevFlow</strong>
        {['Dashboard','Projects','Milestones','Evidence','Verification','Payments','Settings'].map(label =>
          <Link key={label} to={'/' + label.toLowerCase()}>{label}</Link>)}
        <a href="https://github.com/Tharunnagabramhagna/DevFlow">GitHub</a>
        <a href="https://developer.paypal.com/docs/api/invoicing/v2/">PayPal docs</a>
      </footer>
    </div>
  );
}

export default LandingPage;
