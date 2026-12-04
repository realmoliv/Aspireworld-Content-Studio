import type { Item, Status } from '@/types';
import { SectionTitle, Pill } from '@/components/ui';
import { statuses, slug, missing } from '@/constants';
import { getItemDelayBadge } from '@/lib/accountability';

interface BoardViewProps {
  items: Item[];
  onOpen: (id: string) => void;
  onStatus: (id: string, status: Status) => void;
  canWrite?: boolean;
  canApprove?: boolean;
}

export function BoardView({ items, onOpen, onStatus, canWrite = false, canApprove = false }: BoardViewProps) {
  return (
    <>
      <SectionTitle
        eyebrow="PRODUCTION FLOW"
        title="WEEK BOARD"
        action={<Pill>{items.length} ACTIVE ITEMS</Pill>}
      />
      <div className="board">
        {statuses.map((status, index) => (
          <section
            className="board-column"
            key={status}
            onDragOver={(e) => {
              if (canWrite || (canApprove && status === 'Approved')) e.preventDefault();
            }}
            onDrop={(e) => {
              const itemId = e.dataTransfer.getData('item-id');
              if (!itemId) return;
              if (status === 'Approved' && canApprove) {
                onStatus(itemId, status);
              } else if (canWrite) {
                onStatus(itemId, status);
              }
            }}
          >
            <header>
              <span>0{index + 1}</span>
              <strong>{status.toUpperCase()}</strong>
              <small>{items.filter((i) => i.status === status).length}</small>
            </header>
            <div className="board-stack">
              {items
                .filter((i) => i.status === status)
                .map((item) => (
                  <button
                    key={item.id}
                    draggable={canWrite || (canApprove && item.status === 'In Review')}
                    onDragStart={(e) => {
                      if (!(canWrite || (canApprove && item.status === 'In Review'))) {
                        e.preventDefault();
                        return;
                      }
                      e.dataTransfer.setData('item-id', item.id);
                    }}
                    className="board-card"
                    onClick={() => onOpen(item.id)}
                  >
                    <span className={`pillar-line pillar-${slug(item.pillar)}`} />
                    <small>
                      {item.date.slice(8)} NOV · {item.type.toUpperCase()}
                    </small>
                    <strong>{item.title}</strong>
                    <div>
                      <Pill>{item.pillar}</Pill>
                      {(() => {
                        const delayBadge = getItemDelayBadge(item);
                        return delayBadge ? (
                          <span className={`delay-indicator-badge delay-indicator-${delayBadge.toLowerCase()}`}>
                            {delayBadge}
                          </span>
                        ) : null;
                      })()}
                      {missing(item) && <i className="missing-dot" />}
                    </div>
                  </button>
                ))}
            </div>
          </section>
        ))}
      </div>
    </>
  );
}
