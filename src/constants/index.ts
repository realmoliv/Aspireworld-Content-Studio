import type { Status, Pillar, ContentType, Item, Lead, ReferenceItem, TeamMember } from '@/types';

export const defaultTeamMembers: TeamMember[] = [
  { id: 'tm_akshay', full_name: 'Akshay Kumar', role: 'admin', avatar_initials: 'AK', avatar_url: '/avatars/Akshay.jpg' },
  { id: 'tm_avani', full_name: 'Avani', role: 'editor', avatar_initials: 'AV', avatar_url: '/avatars/avani.jpg' },
  { id: 'tm_sanchit', full_name: 'Sanchit', role: 'editor', avatar_initials: 'SC', avatar_url: '/avatars/Sanchit.jpg' },
];

/** Resolve a team member's avatar_url and fallback initials by id or display name. */
export function getTeamMemberAvatar(
  nameOrId?: string | null,
  members: TeamMember[] = defaultTeamMembers
): { avatarUrl: string | null; initials: string } {
  const key = (nameOrId || '').trim();
  const lower = key.toLowerCase();
  const pool = members.length > 0 ? members : defaultTeamMembers;
  const match = lower
    ? pool.find(
        (m) =>
          m.id === key ||
          m.full_name.toLowerCase() === lower ||
          m.full_name.toLowerCase().split(' ')[0] === lower.split(' ')[0]
      )
    : undefined;
  const fallbackMatch =
    !match && lower
      ? defaultTeamMembers.find(
          (m) =>
            m.full_name.toLowerCase() === lower ||
            m.full_name.toLowerCase().split(' ')[0] === lower.split(' ')[0]
        )
      : undefined;

  const resolved = match || fallbackMatch;
  const avatarUrl = resolved?.avatar_url || fallbackMatch?.avatar_url || null;
  const computedInitials = key
    ? key
        .split(/\s+/)
        .filter(Boolean)
        .slice(0, 2)
        .map((w) => w[0].toUpperCase())
        .join('')
    : 'AW';
  const initials = resolved?.avatar_initials || computedInitials || 'AW';
  return { avatarUrl, initials };
}

export const statuses: Status[] = [
  'Idea',
  'Briefed',
  'In Design/Edit',
  'In Review',
  'Approved',
  'Scheduled',
  'Posted',
  'Publishing Failed',
];

export const pillars: Pillar[] = [
  'Proof',
  'Behind the Scenes',
  'Value',
  'People',
  'Offer',
  'Festive',
];

export const types: ContentType[] = [
  'Reel',
  'Post',
  'Carousel',
  'Story',
  'Story series',
  'Festival Creative',
  'Feed Video',
  'UGC Video',
];

export const checklistMap: Record<ContentType, string[]> = {
  Reel: [
    'Hook in first 2–3s (Visual movement or audio pattern interrupt)',
    'Captions burned in (Over 70% of viewers watch Reels on mute)',
    'Text inside 9:16 safe zone (Clear of top header, bottom caption & right icons)',
    'Trending or licensed audio synced to edit cuts',
    'High visual retention pacing (Cut every 2–4 seconds)',
    'Clear CTA to Save, Share or Comment (Triggers algorithm reach)',
    'Cover frame selected & centered for 1:1 profile grid',
  ],
  Carousel: [
    'Slide 1 scroll-stopping hook & bold headline (Must demand a swipe)',
    'Swipe prompt / visual cue on Slide 1 (Right arrow or "Swipe >")',
    'One clear, focused value takeaway per slide (High legibility on mobile)',
    'Visual continuity across slides (Consistent fonts, colors & slide connectors)',
    'Key content centered in 4:5 frame (Safe from 1:1 profile feed crop)',
    'Slide 5 (final slide) clear Save for later & Share CTA',
    'Caption adds deeper context to slide summaries',
  ],
  Post: [
    '3-second visual focal point (Immediate clarity on mobile screen)',
    'Clean typography with strong contrast against background',
    '4:5 aspect ratio (1080 × 1350) with 1:1 profile grid safe center',
    'Brand identity (Logo, font hierarchy & brand colors applied)',
    'Engaging first 2 lines of caption (Hook before "more" tap)',
    'Conversation-starter question or prompt to drive comments',
    'Up to 5 relevant niche hashtags in caption',
  ],
  Story: [
    'Interactive engagement sticker (Poll, Question Box, Quiz, Slider, or Link)',
    'Top & bottom safe zones (Keep top 250px and bottom 250px clear of text)',
    'Native, casual aesthetic (Authentic, unfiltered, direct-to-audience vibe)',
    'Scannable in under 5 seconds (Quick text or high-energy clip)',
    'Direct action callout (e.g. "Tap link below" or "DM us KEYWORD")',
  ],
  'Story series': [
    'Story 1 curiosity hook or interactive poll (Maximizes completion rate)',
    'Sequential narrative flow across frames (Hook → Context → Value → CTA)',
    'Numbered progression indicator on each story (e.g. 1/4, 2/4)',
    'Consistent sticker & typography placement across all slides',
    'Safe zone margins checked on every individual story frame',
    'Final story clear direct response CTA (Link, DM, or Booking)',
  ],
  'Festival Creative': [
    'Accurate festival / cultural greeting & date relevance',
    'Festive theme & celebratory color palette integrated',
    'Aspire World brand logo subtly integrated (Not overpowering the greeting)',
    '4:5 vertical portrait feed framing with 1:1 center-safe crop',
    'Warm, inclusive community-focused caption copy',
    'Festive / occasion-specific trending hashtags included',
  ],
  'Feed Video': [
    'Hook in first 3 seconds (visual or spoken clarity)',
    '4:5 or 16:9 framing verified with legible captions',
    'Clear value takeaway and direct CTA in caption',
  ],
  'UGC Video': [
    'Authentic creator-style opening without heavy branding',
    'Natural pacing with clear product/service proof',
    'Audio clarity and burned-in captions verified',
  ],
};

export function getChecklistForType(type: ContentType): string[] {
  return checklistMap[type] || checklistMap.Reel;
}

export const defaultChecklist: string[] = checklistMap.Reel;

export const defaultTasksByContentType: Record<
  string,
  Array<{ roleLabel: string; isRequired: boolean }>
> = {
  Reel: [
    { roleLabel: 'Script & Hook', isRequired: true },
    { roleLabel: 'Shoot / Footage', isRequired: true },
    { roleLabel: 'Video Edit & Captions', isRequired: true },
    { roleLabel: 'Copy & Hashtags', isRequired: true },
  ],
  Carousel: [
    { roleLabel: 'Slide Copy & Structure', isRequired: true },
    { roleLabel: 'Slide Design', isRequired: true },
    { roleLabel: 'Caption & CTA', isRequired: true },
  ],
  Post: [
    { roleLabel: 'Creative Design', isRequired: true },
    { roleLabel: 'Caption & Hashtags', isRequired: true },
  ],
  Story: [
    { roleLabel: 'Story Frame Design / Clip', isRequired: true },
    { roleLabel: 'Sticker & CTA Check', isRequired: false },
  ],
  'Story series': [
    { roleLabel: 'Story Sequence Plan', isRequired: true },
    { roleLabel: 'Frames Design / Clips', isRequired: true },
    { roleLabel: 'CTA & Link Check', isRequired: true },
  ],
  'Festival Creative': [
    { roleLabel: 'Festive Design', isRequired: true },
    { roleLabel: 'Brand & Logo Check', isRequired: true },
    { roleLabel: 'Caption Copy', isRequired: true },
  ],
  'Feed Video': [
    { roleLabel: 'Script & Hook', isRequired: true },
    { roleLabel: 'Video Edit & Captions', isRequired: true },
    { roleLabel: 'Caption & CTA', isRequired: true },
  ],
  'UGC Video': [
    { roleLabel: 'Creator Brief & Hook', isRequired: true },
    { roleLabel: 'Raw Clip Capture', isRequired: true },
    { roleLabel: 'Edit & Captions', isRequired: true },
  ],
};

export const specMap: Record<string, string[]> = {
  Reel: [
    '1080 × 1920',
    '9:16',
    '15–30 seconds',
    'Text clear of top 14% and bottom 20%',
    'Burned-in captions',
    'Hook in first 2 seconds',
    'Keep key content centered',
  ],
  Post: ['1080 × 1350', '4:5', 'Keep key content centered'],
  Carousel: [
    'Up to 5 slides',
    '1080 × 1350',
    'First slide is the hook',
    'Last slide is the CTA',
    'Keep key content centered',
  ],
  Story: ['1080 × 1920', '9:16', 'Keep top and bottom 250 px clear'],
  'Story series': ['1080 × 1920', '9:16', 'Keep top and bottom 250 px clear'],
  'Festival Creative': [
    '1080 × 1920 and 1080 × 1350',
    'WhatsApp-share version',
    'Keep key content centered',
  ],
  'Feed Video': ['1080 × 1350', '4:5', 'Burned-in captions', 'Hook in first 3 seconds'],
  'UGC Video': ['1080 × 1920', '9:16', 'Natural creator framing', 'Burned-in captions'],
};

export const templates: [string, ContentType, string][] = [
  [
    'Client-getting Reel',
    'Reel',
    'Hook (2 s), proof montage, services line, CTA “DM BOOK for a free consultation”',
  ],
  ['Case study Reel', 'Reel', 'Problem, what we made, result, CTA'],
  [
    'Behind the Scenes Reel',
    'Reel',
    'Open on action. Show process, decisions and finished output.',
  ],
  ['Value Carousel', 'Carousel', '“3 mistakes artists make...”, one idea per slide, CTA slide'],
  ['Offer post', 'Post', 'One clear service. One clear outcome. One CTA.'],
  ['Festival creative', 'Festival Creative', 'Greeting, logo, no sales pitch'],
  ['Testimonial Story', 'Story', 'Quote, proof, client name, supporting frame'],
];

export const savedReferences: ReferenceItem[] = [
  {
    label: 'AW-APL-01 Raw Footages',
    url: 'https://drive.google.com/drive/folders/1aB8AqRJy6WGMKGoPNa45TUt0qzPDJthC?usp=sharing',
    type: 'Raw footage (Drive)',
    pillar: 'Proof',
    instruction: 'Main project raw camera footage and takes for edit.',
  },
  {
    label: 'AW-APL-01 BTS',
    url: 'https://drive.google.com/drive/folders/1pm__Wh84_6zClbYh93YO4RWHtFHpmCEj?usp=sharing',
    type: 'Raw footage (Drive)',
    pillar: 'Behind the Scenes',
    instruction: 'Behind-the-scenes video and photo coverage.',
  },
  {
    label: 'AW-APL-01 Final Deliverables',
    url: 'https://drive.google.com/drive/folders/1q4er5N3sOLyIWes7kXwyOesPerWEq9zF?usp=sharing',
    type: 'Brand asset',
    pillar: 'Proof',
    instruction: 'Master exports, color-graded deliverables and final cuts.',
  },
  {
    label: 'Trendzilla — Shark Tank sourcing',
    url: 'https://drive.google.com/drive/folders/1ibKPX6oXL0cbpCg-VnGRIzuosG571Xhr?usp=sharing',
    type: 'Raw footage (Drive)',
    pillar: 'Proof',
    instruction: 'Build the case study from the strongest artist moments.',
  },
  {
    label: 'Trendzilla — Campaign OTN',
    url: 'https://drive.google.com/drive/folders/1FNH_Wg6qYAUZtzVZNB28rGJUT3P0tifA?usp=sharing',
    type: 'Raw footage (Drive)',
    pillar: 'Proof',
    instruction: 'Show campaign range before individual details.',
  },
  {
    label: 'RAD Event — Flow State',
    url: 'https://drive.google.com/drive/folders/1y4ZPCTTbKT7iTaeRYN9oWlEA9vDBs37E?usp=sharing',
    type: 'Raw footage (Drive)',
    pillar: 'Proof',
    instruction: 'Prioritize energy, crowd and brand presence.',
  },
  {
    label: '10KD behind the scenes',
    url: 'https://drive.google.com/drive/folders/1cR4VJi6Np40TNgS38Rhxyqq40XGN-ZBn?usp=sharing',
    type: 'Raw footage (Drive)',
    pillar: 'Behind the Scenes',
    instruction: 'Use process footage. Keep cuts direct.',
  },
];

export const slug = (x: string) => x.toLowerCase().replace(/ /g, '-').replace(/\//g, '-');

export function getUserDesignation(fullNameOrEmail?: string, role?: string, email?: string): string {
  const combined = `${fullNameOrEmail || ''} ${email || ''}`.toLowerCase();
  if (role !== undefined) {
    if (role === 'reviewer') return 'REVIEWER';
    if (role === 'admin') return 'ADMIN / STRATEGIST';
    if (role === 'editor') {
      if (combined.includes('avani')) return 'DESIGNER';
      if (combined.includes('sanchit')) return 'CINEMATOGRAPHER / EDITOR';
      return 'EDITOR';
    }
    return 'TEAM MEMBER';
  }
  if (combined.includes('avani')) {
    return 'DESIGNER';
  }
  if (combined.includes('sanchit')) {
    return 'CINEMATOGRAPHER / EDITOR';
  }
  if (combined.includes('akshay')) {
    return 'ADMIN / STRATEGIST';
  }
  return 'CREATIVE / TEAM';
}

export function getUserTitleCaseDesignation(fullNameOrEmail?: string, role?: string, email?: string): string {
  const combined = `${fullNameOrEmail || ''} ${email || ''}`.toLowerCase();
  if (role !== undefined) {
    if (role === 'reviewer') return 'Reviewer';
    if (role === 'admin') return 'Admin / Strategist';
    if (role === 'editor') {
      if (combined.includes('avani')) return 'Designer';
      if (combined.includes('sanchit')) return 'Cinematographer / Editor';
      return 'Editor';
    }
    return 'Team Member';
  }
  if (combined.includes('avani')) {
    return 'Designer';
  }
  if (combined.includes('sanchit')) {
    return 'Cinematographer / Editor';
  }
  if (combined.includes('akshay')) {
    return 'Admin / Strategist';
  }
  return 'Creative';
}

export const missing = (i: Item) => !i.assignee || !i.copy.onScreen || !i.references.length;

export const makeItem = (
  id: string,
  date: string,
  type: ContentType,
  pillar: Pillar,
  title: string,
  raw?: string,
  verifyDate?: boolean
): Item => ({
  id,
  title,
  type,
  pillar,
  goal:
    pillar === 'Offer' || pillar === 'Proof'
      ? 'Get Clients'
      : pillar === 'Festive'
        ? 'Festive'
        : 'Build Trust',
  date,
  time: '18:30',
  status: 'Idea',
  assignee: '',
  priority: pillar === 'Offer' ? 'High' : 'Normal',
  brief: '',
  copy: {
    onScreen: '',
    caption: '',
    hashtags: '',
    cta: '',
    script: '',
  },
  references: raw
    ? [
        {
          url: raw,
          label: 'Raw footage',
          instruction: 'Use the strongest proof moments. Do not change the source files.',
          type: 'Raw footage (Drive)',
        },
      ]
    : [],
  shots: [{ order: '01', visual: '', text: '' }],
  specs: specMap[type] || [],
  assets: [],
  checklist: getChecklistForType(type).map((label) => ({ label, done: false })),
  comments: [],
  verifyDate,
});

export const initialItems: Item[] = [];

export const initialLeads: Lead[] = [];

export const leadStatuses = [
  'New',
  'Qualified',
  'Call booked',
  'On hold',
  'Closed',
  'No response',
  'Cancelled',
  'Lost',
  'Wrong data',
] as const;

export const leadSources = ['Ad', 'Organic', 'Outreach', 'Referral'] as const;

export const holdReasons = [
  'Budget — Waiting on funds / budget allocation',
  'Timing — Postponed / Q1-Q2 launch',
  'Thinking — Evaluating proposal / comparing quotes',
  'Decision maker unavailable / waiting on approval',
] as const;

export const dateChangeReasons = [
  'Client rescheduled',
  'We rescheduled',
  'No response',
  'Client requested more time',
  'Custom reason',
] as const;

export const leadStatusConfig: Record<
  string,
  { label: string; color: string; bg: string; border: string }
> = {
  New: { label: 'NEW', color: '#38bdf8', bg: 'rgba(56, 189, 248, 0.1)', border: '#38bdf8' },
  Qualified: { label: 'QUALIFIED', color: '#818cf8', bg: 'rgba(129, 140, 248, 0.1)', border: '#818cf8' },
  'Call booked': { label: 'CALL BOOKED', color: '#34d399', bg: 'rgba(52, 211, 153, 0.12)', border: '#34d399' },
  'On hold': { label: 'ON HOLD', color: '#fbbf24', bg: 'rgba(251, 191, 36, 0.12)', border: '#fbbf24' },
  Closed: { label: 'CLOSED', color: '#22c55e', bg: 'rgba(34, 197, 94, 0.15)', border: '#22c55e' },
  'No response': { label: 'NO RESPONSE', color: '#fb923c', bg: 'rgba(251, 146, 60, 0.12)', border: '#fb923c' },
  Cancelled: { label: 'CANCELLED', color: '#f87171', bg: 'rgba(248, 113, 113, 0.1)', border: '#f87171' },
  Lost: { label: 'LOST', color: '#ef4444', bg: 'rgba(239, 68, 68, 0.12)', border: '#ef4444' },
  'Wrong data': { label: 'WRONG DATA', color: '#9ca3af', bg: 'rgba(156, 163, 175, 0.08)', border: '#4b5563' },
};

