import { useState } from 'react'

export type MascotName = 'Tori' | 'Cha Cha' | 'Jodie' | 'Celly' | 'Roke'

/* Tehj's correction (2 Dec 2026): blue is Tori, yellow is Cha Cha, green is
   Jodie, red is Celly, purple is Roke. The site's filenames do NOT match the
   mascots (tori.webp is the purple robot), so `image` maps each name to the
   file that actually shows that mascot. */
const MASCOTS: { name: MascotName; image: string; tone: string; description: string }[] = [
  { name: 'Tori', image: 'jodie', tone: 'var(--rt-blue)', description: 'Imaginative problem-solver' },
  { name: 'Cha Cha', image: 'chacha', tone: 'var(--rt-yellow)', description: 'Adventurous and bold' },
  { name: 'Jodie', image: 'roke', tone: 'var(--rt-green)', description: 'Kind and reliable' },
  { name: 'Celly', image: 'celly', tone: 'var(--rt-red)', description: 'Brave, determined leader' },
  { name: 'Roke', image: 'tori', tone: 'var(--rt-purple)', description: 'Fast, curious idea-maker' },
]

const mascotByName = Object.fromEntries(MASCOTS.map((mascot) => [mascot.name, mascot])) as Record<MascotName, (typeof MASCOTS)[number]>

/** Official RoboThink character artwork, self-hosted in public/mascots/ so
 *  it always renders — the remote robothink.co.uk files are only a
 *  reference now. If a local file is ever missing, show the mascot's
 *  initial — never a drawn robot. */
export function MascotPortrait({
  name,
  className = 'w-12 h-12',
  title,
}: {
  name: MascotName
  className?: string
  title?: string
}) {
  const mascot = mascotByName[name]
  const [imageFailed, setImageFailed] = useState(false)
  const imageUrl = `/mascots/${mascot.image}.webp`

  return (
    <span className={`inline-flex items-center justify-center shrink-0 overflow-hidden ${className}`}>
      {!imageFailed ? (
        <img
          src={imageUrl}
          alt={title ?? name}
          title={`${name} — ${mascot.description}`}
          className="w-full h-full object-contain"
          loading="lazy"
          onError={() => setImageFailed(true)}
        />
      ) : (
        <span
          className="w-full h-full inline-flex items-center justify-center rounded-full text-lg font-extrabold"
          style={{ background: 'var(--rt-paper)', color: mascot.tone, border: `2px solid ${mascot.tone}` }}
          role="img"
          aria-label={title ?? name}
        >
          {name.charAt(0)}
        </span>
      )}
    </span>
  )
}

/** Compact lineup used in the shared app shell so every RoboThink friend is visible. */
export function MascotCrew({ className = '', portraitClassName = 'w-8 h-8 mx-auto' }: { className?: string; portraitClassName?: string }) {
  return (
    <div className={`grid grid-cols-5 gap-1 ${className}`} aria-label="Meet the RoboThink mascots">
      {MASCOTS.map((mascot) => (
        <div key={mascot.name} className="min-w-0 text-center" title={`${mascot.name}: ${mascot.description}`}>
          <MascotPortrait name={mascot.name} className={portraitClassName} />
          <span className="block truncate leading-tight font-semibold text-slate-600 text-[9px]">{mascot.name}</span>
        </div>
      ))}
    </div>
  )
}

/** Official RoboThink wordmark, self-hosted in public/ so it always renders,
 *  with a text-only fallback. */
export function RoboThinkLogo({ className = 'w-40' }: { className?: string }) {
  const [imageFailed, setImageFailed] = useState(false)
  const logoUrl = '/robothink-logo.png'

  return !imageFailed ? (
    <img
      src={logoUrl}
      alt="RoboThink — Build, Code and Play with Robots"
      className={`${className} h-auto object-contain object-left`}
      onError={() => setImageFailed(true)}
    />
  ) : (
    <span className={`inline-flex items-center gap-2 ${className}`} role="img" aria-label="RoboThink">
      <span className="font-extrabold tracking-tight text-slate-700">
        <span className="text-[color:var(--rt-red)]">R</span><span className="text-[color:var(--rt-yellow)]">o</span><span className="text-[color:var(--rt-green)]">b</span><span className="text-[color:var(--rt-blue)]">o</span><span>Think</span>
      </span>
    </span>
  )
}

/** Official Creative IQ logo. The artwork is white, so it sits on the brand's
 *  green-to-teal gradient exactly as on creative-iq.co.uk. */
export function CreativeIqLogo({ className = 'w-40' }: { className?: string }) {
  return (
    <span className={className + ' inline-flex items-center rounded-xl p-2 shadow-sm'} style={{ background: 'linear-gradient(135deg, #5f8a2c 0%, #4f8f86 100%)' }}>
      <img
        src="https://www.creative-iq.co.uk/wp-content/uploads/2025/05/Logo.webp"
        alt="creative IQ"
        className="h-14 w-auto max-w-full object-contain object-left"
      />
    </span>
  )
}
