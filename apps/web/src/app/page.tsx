import Link from 'next/link';
import { Logo } from '@/components/logo';
import { ThemeToggle } from '@/components/theme-toggle';
import { getCurrentUser } from '@/lib/auth';
import { signupMode, signupPolicy } from '@/lib/invites';
import s from './landing.module.css';

// The trace in the product view is a made-up example. Keep the other claims true to the app.
export default async function LandingPage() {
    const user = await getCurrentUser();
    // Whether a visitor can start making an account without an invite
    const signupOpen = signupMode(signupPolicy()) !== 'closed';

    const main = user
        ? { href: '/traces', label: 'Open dashboard' }
        : signupOpen
          ? { href: '/login?mode=signup', label: 'Create account' }
          : { href: '/login', label: 'Log in' };

    return (
        <div className={s.page}>
            <div className={s.wrap}>
                <nav className={s.nav}>
                    <Logo />
                    <div className={s.links}>
                        <a href="#traces">Traces</a>
                        <a href="#evals">Evals</a>
                        <a href="#sdk">SDK</a>
                        <a href="#data">Your data</a>
                    </div>
                    <div className={s.acts}>
                        <ThemeToggle />
                        {!user && signupOpen && <Link href="/login">Log in</Link>}
                        <Link className={!user && signupOpen ? `${s.btn} ${s.extra}` : s.btn} href={main.href}>
                            {main.label}
                        </Link>
                    </div>
                </nav>
            </div>

            <header className={`${s.wrap} ${s.hero}`}>
                <h1>Your AI app gave a wrong answer. Find the step that did it.</h1>
                <div>
                    <p>
                        TraceLens records every search, prompt and model call behind a reply, so you can
                        read what happened instead of guessing.
                    </p>
                    <div className={s.row}>
                        <Link className={s.btn} href={main.href}>{main.label}</Link>
                        <a className={`${s.btn} ${s.alt}`} href="#sdk">See the code</a>
                    </div>
                </div>
            </header>

            <div className={s.band} id="traces">
                <div className={s.wrap}>
                    <div className={s.win}>
                        <div className={s.bar}>
                            <span>Support bot / Traces / <b>support-reply</b></span>
                            <span>1,240 ms &nbsp; 484 tokens</span>
                        </div>
                        <div className={s.app}>
                            <div className={s.side}>
                                <div className={s.on}>Traces</div>
                                <div>Evals</div>
                                <div>Prompts</div>
                                <div>API keys</div>
                            </div>
                            <div>
                                <div className={s.ask}>
                                    <span>Customer</span>
                                    <div>Can I return headphones I&apos;ve already opened?</div>
                                    <span>Bot</span>
                                    <div>
                                        Yes, you have 30 days to return them.
                                        <em className={`${s.tag} ${s.bad}`}>Wrong</em>
                                    </div>
                                </div>
                                <div className={s.split}>
                                    <div className={s.steps}>
                                        <div className={s.axis}>
                                            <span>Step</span>
                                            <div><span>0</span><span>620</span><span>1,240 ms</span></div>
                                            <span />
                                        </div>
                                        <div className={`${s.st} ${s.sel}`}>
                                            <div>search-help-docs<small>retrieval</small></div>
                                            <div className={s.track}><i style={{ width: '14.5%', background: '#c2560c' }} /></div>
                                            <em>180 ms</em>
                                        </div>
                                        <div className={s.st}>
                                            <div>build-prompt<small>span</small></div>
                                            <div className={s.track}><i style={{ marginLeft: '14.5%', width: '1.2%', background: '#8a96a8' }} /></div>
                                            <em>12 ms</em>
                                        </div>
                                        <div className={s.st}>
                                            <div>draft-answer<small>gpt-4o-mini</small></div>
                                            <div className={s.track}><i style={{ marginLeft: '15.5%', width: '73.4%' }} /></div>
                                            <em>910 ms</em>
                                        </div>
                                        <div className={s.st}>
                                            <div>check-tone<small>gpt-4o-mini</small></div>
                                            <div className={s.track}><i style={{ marginLeft: '88.9%', width: '10.5%' }} /></div>
                                            <em>130 ms</em>
                                        </div>
                                    </div>
                                    <div className={s.detail}>
                                        <b>search-help-docs</b>
                                        <div className={s.label}>Input</div>
                                        <div className={s.box}>return opened headphones</div>
                                        <div className={s.label}>Output</div>
                                        <div className={s.box}>
                                            <mark>returns-2025.md</mark>
                                            <br />
                                            &quot;Opened electronics can be returned within 30 days.&quot;
                                        </div>
                                        <div className={s.note}>
                                            <b>The search picked last year&apos;s policy</b>
                                            The 2026 file allows 14 days. The model repeated what it was given.
                                        </div>
                                    </div>
                                </div>
                            </div>
                        </div>
                    </div>
                    <p className={s.caption}>
                        An example with sample data. The &quot;Wrong&quot; label and the dark note are ours, to
                        show what you would be looking for.
                    </p>
                </div>
            </div>

            <section id="evals" className={s.section}>
                <div className={`${s.wrap} ${s.two}`}>
                    <div>
                        <h2>Fix it, then prove it stays fixed</h2>
                        <p className={s.lead}>
                            Save the questions that went wrong. Score each new prompt version against them,
                            and fail the build when the average drops.
                        </p>
                    </div>
                    <div>
                        <div className={s.card}>
                            <header><span>support-answer v4, Returns questions</span><span>Average 0.91</span></header>
                            <div className={s.q}>
                                <span>Can I return opened headphones?<em className={`${s.tag} ${s.good}`}>Pass</em></span>
                                <strong>1.00</strong>
                                <span>Says 14 days, matching the current policy.</span>
                            </div>
                            <div className={s.q}>
                                <span>Who pays return shipping?<em className={`${s.tag} ${s.good}`}>Pass</em></span>
                                <strong>0.92</strong>
                                <span>Correct, but leaves out the exception for faulty items.</span>
                            </div>
                            <div className={s.q}>
                                <span>Can I exchange a gift?<em className={`${s.tag} ${s.good}`}>Pass</em></span>
                                <strong>0.81</strong>
                                <span>Right answer, does not mention the gift receipt.</span>
                            </div>
                        </div>
                        <div className={s.ci}>
                            [ci-eval] Average Score: 0.64 (Threshold: 0.7)
                            <br />
                            [ci-eval] FAILED: Quality dropped below threshold (0.64 &lt; 0.7)
                        </div>
                    </div>
                </div>
            </section>

            <section id="sdk" className={`${s.section} ${s.tinted}`}>
                <div className={`${s.wrap} ${s.two}`}>
                    <div>
                        <h2>A few lines around your model calls</h2>
                        <p className={s.lead}>
                            Wrap the steps you care about with the TypeScript SDK. It sends them in the
                            background, so your app does not wait.
                        </p>
                    </div>
                    <pre>
                        <span className={s.k}>const</span> trace = client.trace({'{'}{'\n'}
                        {'  '}name: <span className={s.s}>&apos;support-reply&apos;</span>,{'\n'}
                        {'  '}input: question,{'\n'}
                        {'}'});{'\n\n'}
                        <span className={s.k}>const</span> search = trace.span({'{'}{'\n'}
                        {'  '}name: <span className={s.s}>&apos;search-help-docs&apos;</span>,{'\n'}
                        {'  '}type: <span className={s.s}>&apos;retrieval&apos;</span>,{'\n'}
                        {'}'});{'\n'}
                        <span className={s.k}>const</span> docs = <span className={s.k}>await</span> findDocs(question);{'\n'}
                        search.end({'{'} output: docs {'}'});{'\n\n'}
                        <span className={s.c}>{'// same pattern for each model call'}</span>{'\n'}
                        trace.end({'{'} output: answer {'}'});
                    </pre>
                </div>
            </section>

            <section id="data" className={s.section}>
                <div className={`${s.wrap} ${s.two}`}>
                    <div>
                        <h2>What happens to your data</h2>
                        <p className={s.lead}>
                            Traces hold real customer messages, so here is what TraceLens does with them.
                        </p>
                    </div>
                    <div className={s.list}>
                        <div><h3>Cleaned first</h3><p>Common secrets, emails and card numbers are removed before a trace is stored. It cannot catch everything.</p></div>
                        <div><h3>Kept by you</h3><p>Traces go into a database that you run.</p></div>
                        <div><h3>Kept apart</h3><p>Each account sees only its own projects.</p></div>
                        <div><h3>Keys you control</h3><p>API keys are stored as hashes and can be revoked at any time.</p></div>
                    </div>
                </div>
            </section>

            <div className={s.end}>
                <div className={s.wrap}>
                    <h2>Read your next bad answer step by step</h2>
                    <Link className={s.btn} href={main.href}>{main.label}</Link>
                </div>
            </div>

            <footer className={s.footer}>
                <div className={s.wrap}>TraceLens, traces and evals for AI apps</div>
            </footer>
        </div>
    );
}
