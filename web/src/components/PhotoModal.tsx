import { useEffect } from 'react';

export interface SelectedPhoto {
  url: string;
  title: string;
  description?: string;
}

export function EntryThumbnail({
  photoUrl,
  title,
  description,
  onSelect,
  size = 'md',
}: {
  photoUrl?: string;
  title: string;
  description?: string;
  onSelect: (photo: SelectedPhoto) => void;
  size?: 'sm' | 'md' | 'lg';
}) {
  if (!photoUrl) return null;

  const sizeClasses =
    size === 'sm'
      ? 'w-12 h-12'
      : size === 'lg'
        ? 'w-16 h-16'
        : 'w-14 h-14';

  return (
    <button
      type="button"
      onClick={(e) => {
        e.stopPropagation();
        onSelect({ url: photoUrl, title, description });
      }}
      className={`relative ${sizeClasses} rounded-lg overflow-hidden shrink-0 border border-black/10 shadow-sm group focus:outline-none focus:ring-2 focus:ring-indigo-500`}
      title={`View photo for ${title}`}
      aria-label={`View photo for ${title}`}
    >
      <img
        src={photoUrl}
        alt={title}
        className="w-full h-full object-cover group-hover:scale-105 transition-transform duration-200"
      />
    </button>
  );
}

export default function PhotoModal({
  photo,
  onClose,
}: {
  photo: SelectedPhoto | null;
  onClose: () => void;
}) {
  useEffect(() => {
    if (!photo) return;
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [photo, onClose]);

  if (!photo) return null;

  return (
    <div
      className="fixed inset-0 bg-black/80 backdrop-blur-xs flex items-center justify-center z-50 p-4"
      role="dialog"
      aria-modal="true"
      aria-label={`${photo.title} photo`}
      onClick={onClose}
    >
      <div
        className="relative bg-gray-900 rounded-2xl max-w-2xl w-full overflow-hidden shadow-2xl border border-white/10"
        onClick={(e) => e.stopPropagation()}
      >
        <button
          type="button"
          onClick={onClose}
          aria-label="Close photo"
          className="absolute top-3 right-3 z-10 w-9 h-9 rounded-full bg-black/60 hover:bg-black/80 text-white flex items-center justify-center text-xl font-bold transition-colors"
        >
          ×
        </button>
        <div className="bg-black flex items-center justify-center max-h-[75vh]">
          <img
            src={photo.url}
            alt={photo.title}
            className="max-h-[75vh] w-auto max-w-full object-contain"
          />
        </div>
        <div className="p-4 text-center">
          <h3 className="text-lg font-bold text-white">{photo.title}</h3>
          {photo.description && (
            <p className="text-sm text-gray-300 mt-1">{photo.description}</p>
          )}
        </div>
      </div>
    </div>
  );
}
