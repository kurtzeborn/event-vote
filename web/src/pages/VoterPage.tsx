import { useState, useMemo, useEffect, useRef, useCallback } from 'react';
import { useParams, Link } from 'react-router-dom';
import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query';
import { api, ApiError } from '../api.ts';
import { getDeviceFingerprint } from '../utils/fingerprint.ts';
import { processImageFile } from '../utils/image.ts';
import PhotoModal, { EntryThumbnail, type SelectedPhoto } from '../components/PhotoModal.tsx';
import { getTheme } from '../themes.ts';
import type { EventPublicResponse, VotingOption, VoterSession } from '../types.ts';

// --- localStorage session helpers ---
const SESSION_KEY_PREFIX = 'evote_session_';
const SKIP_ENTRY_KEY_PREFIX = 'evote_skip_entry_';

interface LocalSession {
  voterName: string;
  allocations: Record<string, number>;
  hasVoted: boolean;
}

function loadSession(eventId: string): LocalSession | null {
  try {
    const raw = localStorage.getItem(`${SESSION_KEY_PREFIX}${eventId}`);
    return raw ? JSON.parse(raw) : null;
  } catch { return null; }
}

function saveSession(eventId: string, session: LocalSession) {
  try {
    localStorage.setItem(`${SESSION_KEY_PREFIX}${eventId}`, JSON.stringify(session));
  } catch { /* localStorage full or blocked — ignore */ }
}

function clearSession(eventId: string) {
  try { localStorage.removeItem(`${SESSION_KEY_PREFIX}${eventId}`); } catch { /* ignore */ }
}

function loadSkippedEntry(eventId: string): boolean {
  try {
    return localStorage.getItem(`${SKIP_ENTRY_KEY_PREFIX}${eventId}`) === '1';
  } catch { return false; }
}

function saveSkippedEntry(eventId: string, skipped: boolean) {
  try {
    if (skipped) {
      localStorage.setItem(`${SKIP_ENTRY_KEY_PREFIX}${eventId}`, '1');
    } else {
      localStorage.removeItem(`${SKIP_ENTRY_KEY_PREFIX}${eventId}`);
    }
  } catch { /* ignore */ }
}

export default function VoterPage() {
  const { eventId } = useParams<{ eventId: string }>();
  const queryClient = useQueryClient();
  const fingerprint = useMemo(() => getDeviceFingerprint(), []);
  const [selectedPhoto, setSelectedPhoto] = useState<SelectedPhoto | null>(null);

  // Fetch public event info
  const {
    data: event,
    isLoading: eventLoading,
    error: eventError,
  } = useQuery({
    queryKey: ['publicEvent', eventId],
    queryFn: () => api.getPublicEvent(eventId!),
    enabled: !!eventId,
    refetchInterval: 5000,
  });

  // Fetch voting options (during open status, or during setup when participant entries are enabled)
  const { data: options } = useQuery({
    queryKey: ['options', eventId, fingerprint],
    queryFn: () => api.listOptions(eventId!, fingerprint),
    enabled:
      !!eventId &&
      (event?.status === 'open' ||
        (event?.status === 'setup' && Boolean(event?.config.allowParticipantEntries))),
    refetchInterval: 5000,
  });

  // Fetch my votes
  const { data: myVotes } = useQuery({
    queryKey: ['myVotes', eventId],
    queryFn: () => api.getMyVotes(eventId!, fingerprint),
    enabled: !!eventId,
  });

  if (eventLoading) {
    return <LoadingScreen />;
  }

  if (eventError) {
    const isExpired = eventError instanceof ApiError && eventError.status === 410;
    const errMsg = isExpired
      ? 'This event has expired.'
      : eventError instanceof ApiError && eventError.status === 404
        ? 'Event not found. Check your code and try again.'
        : 'Failed to load event. Please try again.';
    return <ErrorScreen message={errMsg} />;
  }

  if (!event) return <ErrorScreen message="Event not found" />;

  // Route based on event status
  switch (event.status) {
    case 'setup':
      if (event.config.allowParticipantEntries) {
        return (
          <>
            <SetupEntryView
              event={event}
              options={options ?? []}
              fingerprint={fingerprint}
              queryClient={queryClient}
              onSelectPhoto={setSelectedPhoto}
            />
            <PhotoModal photo={selectedPhoto} onClose={() => setSelectedPhoto(null)} />
          </>
        );
      }
      return <WaitingScreen event={event} message="Voting hasn't started yet. Hang tight!" />;
    case 'open':
      return (
        <>
          <VotingView
            event={event}
            options={options ?? []}
            myVotes={myVotes ?? null}
            fingerprint={fingerprint}
            queryClient={queryClient}
            onSelectPhoto={setSelectedPhoto}
          />
          <PhotoModal photo={selectedPhoto} onClose={() => setSelectedPhoto(null)} />
        </>
      );
    case 'closed':
      return <WaitingScreen event={event} message="Voting is closed. Results coming soon!" />;
    case 'revealing':
    case 'complete': {
      const t = getTheme(event.config.theme);
      return (
        <div className={`min-h-screen flex flex-col items-center justify-center ${t.gradient} p-4`}>
          <div className="bg-white rounded-2xl shadow-2xl p-8 w-full max-w-md text-center">
            <h1 className="text-xl font-bold text-gray-900 mb-2">{event.name}</h1>
            <p className="text-gray-600 mb-4">Results are being revealed!</p>
            <Link
              to={`/results/${eventId}`}
              className={`inline-block ${t.buttonPrimary} text-white font-semibold py-3 px-6 rounded-xl transition-colors`}
            >
              View Results
            </Link>
          </div>
        </div>
      );
    }
  }
}

function LoadingScreen() {
  return (
    <div className="min-h-screen flex items-center justify-center bg-gradient-to-br from-indigo-500 to-purple-600">
      <div className="text-white text-xl animate-pulse">Loading...</div>
    </div>
  );
}

function ErrorScreen({ message }: { message: string }) {
  return (
    <div className="min-h-screen flex flex-col items-center justify-center bg-gradient-to-br from-indigo-500 to-purple-600 p-4">
      <div className="bg-white rounded-2xl shadow-2xl p-8 w-full max-w-md text-center">
        <p className="text-red-600 text-lg mb-4">{message}</p>
        <Link to="/" className="text-indigo-600 hover:text-indigo-800 font-medium">
          ← Back to Home
        </Link>
      </div>
    </div>
  );
}

function WaitingScreen({
  event,
  message,
}: {
  event: EventPublicResponse;
  message: string;
}) {
  const t = getTheme(event.config.theme);
  return (
    <div className={`min-h-screen flex flex-col items-center justify-center ${t.gradient} p-4`}>
      <div className="bg-white rounded-2xl shadow-2xl p-8 w-full max-w-md text-center">
        <h1 className="text-xl font-bold text-gray-900 mb-2">{event.name}</h1>
        <div className="text-4xl mb-4 animate-pulse">⏳</div>
        <p className="text-gray-600 mb-4">{message}</p>
        <p className="text-xs text-gray-400 mt-4">This page auto-refreshes</p>
      </div>
    </div>
  );
}

function SetupEntryView({
  event,
  options,
  fingerprint,
  queryClient,
  onSelectPhoto,
}: {
  event: EventPublicResponse;
  options: VotingOption[];
  fingerprint: string;
  queryClient: ReturnType<typeof useQueryClient>;
  onSelectPhoto: (photo: SelectedPhoto) => void;
}) {
  const t = getTheme(event.config.theme);

  return (
    <div className={`min-h-screen ${t.gradient} p-4 pb-12`}>
      <div className="max-w-lg mx-auto">
        <div className="text-center mb-6 pt-4">
          <h1 className="text-2xl font-bold text-white">{event.name}</h1>
          <p className="text-white/85 text-sm mt-1">
            Add your entry before voting begins. Voting will start automatically when opened!
          </p>
        </div>

        <ParticipantEntrySection
          event={event}
          options={options}
          fingerprint={fingerprint}
          queryClient={queryClient}
          onSelectPhoto={onSelectPhoto}
          defaultExpanded
        />

        {options.length > 0 && (
          <div className="mt-6">
            <h2 className="text-sm font-semibold text-white/90 uppercase tracking-wide mb-3">
              Entries So Far ({options.length})
            </h2>
            <div className="space-y-3">
              {options.map((option) => (
                <div key={option.id} className="bg-white rounded-xl p-4 shadow-lg flex items-center gap-3">
                  <EntryThumbnail
                    photoUrl={option.photoUrl}
                    title={option.title}
                    description={option.description}
                    onSelect={onSelectPhoto}
                    size="md"
                  />
                  <div className="flex-1 min-w-0">
                    <div className="flex items-center gap-2 flex-wrap">
                      <h3 className="font-semibold text-gray-900">{option.title}</h3>
                      {option.isOwner && (
                        <span className="text-xs bg-indigo-100 text-indigo-700 font-medium px-2 py-0.5 rounded-full">
                          Your entry
                        </span>
                      )}
                    </div>
                    {option.description && (
                      <p className="text-sm text-gray-500 mt-0.5">{option.description}</p>
                    )}
                  </div>
                </div>
              ))}
            </div>
          </div>
        )}
      </div>
    </div>
  );
}

function ParticipantEntrySection({
  event,
  options,
  fingerprint,
  queryClient,
  onSelectPhoto,
  defaultExpanded = false,
}: {
  event: EventPublicResponse;
  options: VotingOption[];
  fingerprint: string;
  queryClient: ReturnType<typeof useQueryClient>;
  onSelectPhoto: (photo: SelectedPhoto) => void;
  defaultExpanded?: boolean;
}) {
  const myOption = options.find((o) => o.isOwner);
  const requirePhoto = Boolean(event.config.requireEntryPhoto);
  const t = getTheme(event.config.theme);

  const [hasSkipped, setHasSkipped] = useState(() => loadSkippedEntry(event.id));
  const [isFormOpen, setIsFormOpen] = useState(
    () => defaultExpanded && !myOption && !loadSkippedEntry(event.id),
  );
  const [isEditing, setIsEditing] = useState(false);
  const [title, setTitle] = useState('');
  const [description, setDescription] = useState('');
  const [photoDataUrl, setPhotoDataUrl] = useState<string | undefined>();
  const [removePhoto, setRemovePhoto] = useState(false);
  const [formError, setFormError] = useState('');
  const cameraInputRef = useRef<HTMLInputElement>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);

  const invalidateOptions = () => {
    queryClient.invalidateQueries({ queryKey: ['options', event.id] });
    queryClient.invalidateQueries({ queryKey: ['event', event.id] });
  };

  const addMutation = useMutation({
    mutationFn: () =>
      api.addParticipantOption(
        event.id,
        {
          title: title.trim(),
          description: description.trim() || undefined,
          photoDataUrl,
        },
        fingerprint,
      ),
    onSuccess: () => {
      setTitle('');
      setDescription('');
      setPhotoDataUrl(undefined);
      setRemovePhoto(false);
      setFormError('');
      setIsFormOpen(false);
      setIsEditing(false);
      setHasSkipped(false);
      saveSkippedEntry(event.id, false);
      invalidateOptions();
    },
    onError: (err: Error) => {
      setFormError(err instanceof ApiError ? err.message : 'Failed to submit entry');
    },
  });

  const updateMutation = useMutation({
    mutationFn: () =>
      api.updateParticipantOption(
        event.id,
        myOption!.id,
        {
          title: title.trim(),
          description: description.trim(),
          photoDataUrl,
          removePhoto: removePhoto || undefined,
        },
        fingerprint,
      ),
    onSuccess: () => {
      setPhotoDataUrl(undefined);
      setRemovePhoto(false);
      setFormError('');
      setIsEditing(false);
      invalidateOptions();
    },
    onError: (err: Error) => {
      setFormError(err instanceof ApiError ? err.message : 'Failed to update entry');
    },
  });

  const deleteMutation = useMutation({
    mutationFn: () => api.deleteParticipantOption(event.id, myOption!.id, fingerprint),
    onSuccess: () => {
      setTitle('');
      setDescription('');
      setPhotoDataUrl(undefined);
      setRemovePhoto(false);
      setFormError('');
      setIsEditing(false);
      if (defaultExpanded) {
        setIsFormOpen(true);
      }
      invalidateOptions();
      queryClient.invalidateQueries({ queryKey: ['myVotes', event.id] });
    },
    onError: (err: Error) => {
      setFormError(err instanceof ApiError ? err.message : 'Failed to remove entry');
    },
  });

  const handlePhotoChange = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    try {
      setFormError('');
      const processed = await processImageFile(file);
      setPhotoDataUrl(processed);
      setRemovePhoto(false);
    } catch (err) {
      setFormError(err instanceof Error ? err.message : 'Could not process photo');
    }
  };

  const startEditing = () => {
    if (!myOption) return;
    setTitle(myOption.title);
    setDescription(myOption.description ?? '');
    setPhotoDataUrl(undefined);
    setRemovePhoto(false);
    setFormError('');
    setIsEditing(true);
  };

  // If participant already owns an entry and is not currently editing it
  if (myOption && !isEditing) {
    return (
      <div className="bg-white rounded-xl p-4 mb-4 shadow-lg border-2 border-indigo-100">
        <div className="flex items-center justify-between mb-2">
          <span className="text-xs font-bold uppercase tracking-wide text-indigo-600">Your Entry</span>
          <div className="flex items-center gap-3">
            <button
              type="button"
              onClick={startEditing}
              className="text-xs font-medium text-indigo-600 hover:text-indigo-800"
            >
              Edit entry
            </button>
            <button
              type="button"
              onClick={() => deleteMutation.mutate()}
              disabled={deleteMutation.isPending}
              className="text-xs font-medium text-red-600 hover:text-red-800 disabled:opacity-50"
            >
              {deleteMutation.isPending ? 'Removing...' : 'Remove entry'}
            </button>
          </div>
        </div>
        <div className="flex items-center gap-3">
          <EntryThumbnail
            photoUrl={myOption.photoUrl}
            title={myOption.title}
            description={myOption.description}
            onSelect={onSelectPhoto}
            size="md"
          />
          <div className="flex-1 min-w-0">
            <p className="font-semibold text-gray-900">{myOption.title}</p>
            {myOption.description && (
              <p className="text-sm text-gray-500 mt-0.5">{myOption.description}</p>
            )}
          </div>
        </div>
        {formError && <p className="text-xs text-red-600 mt-2">{formError}</p>}
      </div>
    );
  }

  // If form is collapsed in setup view (voter skipped adding an entry)
  if (!isFormOpen && !isEditing && defaultExpanded) {
    return (
      <div className="bg-white rounded-xl p-6 mb-4 shadow-lg text-center">
        <div className="text-3xl mb-2 animate-pulse">⏳</div>
        <p className="font-semibold text-gray-900">Waiting for voting to open...</p>
        <p className="text-xs text-gray-500 mt-1">
          This page will update automatically when voting starts.
        </p>
        <button
          type="button"
          onClick={() => {
            setFormError('');
            setHasSkipped(false);
            saveSkippedEntry(event.id, false);
            setIsFormOpen(true);
          }}
          className="mt-4 inline-flex items-center gap-1.5 text-xs font-semibold text-indigo-600 hover:text-indigo-800 bg-indigo-50 hover:bg-indigo-100 px-3 py-2 rounded-lg transition-colors"
        >
          <span>＋ Add an entry instead</span>
        </button>
      </div>
    );
  }

  // If form is collapsed in open voting view and no entry exists yet
  if (!isFormOpen && !isEditing && !defaultExpanded) {
    return (
      <div className="mb-4 flex items-center justify-between bg-white/15 backdrop-blur-sm rounded-xl px-4 py-2.5">
        <span className="text-xs text-white/90">
          {hasSkipped ? 'Voting only (no entry submitted)' : 'Have an entry to submit? (Optional)'}
        </span>
        <button
          type="button"
          onClick={() => {
            setFormError('');
            setIsFormOpen(true);
          }}
          className="bg-white hover:bg-gray-50 text-gray-900 text-xs font-semibold py-1.5 px-3 rounded-lg shadow-sm flex items-center gap-1 transition-colors"
        >
          <span>＋ Add your entry</span>
        </button>
      </div>
    );
  }

  const effectiveHasPhoto = Boolean(
    photoDataUrl || (isEditing && myOption?.photoUrl && !removePhoto),
  );
  const isSubmitting = addMutation.isPending || updateMutation.isPending;

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    if (!title.trim()) {
      setFormError('Entry title is required');
      return;
    }
    if (requirePhoto && !effectiveHasPhoto) {
      setFormError('A photo is required for entries in this event');
      return;
    }
    if (isEditing) {
      updateMutation.mutate();
    } else {
      addMutation.mutate();
    }
  };

  return (
    <div className="bg-white rounded-xl p-4 mb-4 shadow-lg">
      <div className="flex items-center justify-between mb-3">
        <h2 className="text-base font-bold text-gray-900">
          {isEditing ? 'Edit your entry' : 'Add your entry'}
        </h2>
        {(!defaultExpanded || isEditing) && (
          <button
            type="button"
            onClick={() => {
              setIsFormOpen(false);
              setIsEditing(false);
              setFormError('');
            }}
            className="text-xs text-gray-400 hover:text-gray-600"
          >
            Cancel
          </button>
        )}
      </div>
      <form onSubmit={handleSubmit} className="space-y-3">
        <div>
          <label className="block text-xs font-medium text-gray-700 mb-1">
            Entry Title *
          </label>
          <input
            type="text"
            value={title}
            onChange={(e) => {
              setTitle(e.target.value);
              setFormError('');
            }}
            placeholder="e.g., Frosted Sugar Cookie"
            maxLength={200}
            className={`w-full border border-gray-300 rounded-lg px-3 py-2 text-sm ${t.focusBorder} focus:outline-none`}
          />
        </div>
        <div>
          <label className="block text-xs font-medium text-gray-700 mb-1">
            Description (optional)
          </label>
          <input
            type="text"
            value={description}
            onChange={(e) => setDescription(e.target.value)}
            placeholder="Creator name or details"
            maxLength={500}
            className={`w-full border border-gray-300 rounded-lg px-3 py-2 text-sm ${t.focusBorder} focus:outline-none`}
          />
        </div>
        <div>
          <label className="block text-xs font-medium text-gray-700 mb-1">
            Entry Photo {requirePhoto ? '(Required *)' : '(Optional)'}
          </label>
          <div className="flex items-center gap-2 flex-wrap">
            <label className="inline-flex items-center gap-1.5 text-xs font-medium text-gray-700 bg-gray-100 hover:bg-gray-200 px-3 py-2 rounded-lg cursor-pointer transition-colors">
              <span>📸 Take photo</span>
              <input
                ref={cameraInputRef}
                type="file"
                accept="image/*"
                capture="environment"
                aria-label="Take entry photo"
                onChange={handlePhotoChange}
                className="hidden"
              />
            </label>
            <label className="inline-flex items-center gap-1.5 text-xs font-medium text-gray-700 bg-gray-100 hover:bg-gray-200 px-3 py-2 rounded-lg cursor-pointer transition-colors">
              <span>🖼️ {effectiveHasPhoto ? 'Change photo' : 'Choose photo'}</span>
              <input
                ref={fileInputRef}
                type="file"
                accept="image/*"
                aria-label="Entry photo"
                onChange={handlePhotoChange}
                className="hidden"
              />
            </label>
            {effectiveHasPhoto && (
              <div className="flex items-center gap-2">
                <img
                  src={photoDataUrl || myOption?.photoUrl}
                  alt="Entry preview"
                  className="w-12 h-12 rounded-lg object-cover border border-gray-200"
                />
                {!requirePhoto && (
                  <button
                    type="button"
                    onClick={() => {
                      setPhotoDataUrl(undefined);
                      setRemovePhoto(true);
                      if (cameraInputRef.current) cameraInputRef.current.value = '';
                      if (fileInputRef.current) fileInputRef.current.value = '';
                    }}
                    className="text-xs text-red-600 hover:underline"
                  >
                    Remove photo
                  </button>
                )}
              </div>
            )}
          </div>
        </div>
        {formError && (
          <div className="bg-red-50 border border-red-200 text-red-600 rounded-lg p-2 text-xs">
            {formError}
          </div>
        )}
        <button
          type="submit"
          disabled={isSubmitting || !title.trim()}
          className={`w-full ${t.buttonPrimary} text-white font-semibold py-2.5 rounded-lg disabled:opacity-50 text-sm transition-colors`}
        >
          {isSubmitting
            ? isEditing
              ? 'Saving...'
              : 'Submitting...'
            : isEditing
              ? 'Save Entry'
              : 'Submit Entry'}
        </button>
        {!isEditing && !myOption && (
          <button
            type="button"
            onClick={() => {
              setFormError('');
              setHasSkipped(true);
              saveSkippedEntry(event.id, true);
              setIsFormOpen(false);
            }}
            className="w-full text-center text-xs font-medium text-gray-500 hover:text-gray-700 py-1.5 transition-colors"
          >
            Skip — I&apos;m just voting
          </button>
        )}
      </form>
    </div>
  );
}

function VotingView({
  event,
  options,
  myVotes,
  fingerprint,
  queryClient,
  onSelectPhoto,
}: {
  event: EventPublicResponse;
  options: VotingOption[];
  myVotes: VoterSession | null;
  fingerprint: string;
  queryClient: ReturnType<typeof useQueryClient>;
  onSelectPhoto: (photo: SelectedPhoto) => void;
}) {
  const local = loadSession(event.id);
  const [voterName, setVoterName] = useState(myVotes?.voterName ?? local?.voterName ?? '');
  const [nameConfirmed, setNameConfirmed] = useState(
    // Auto-confirm if returning voter already has a name on record
    !!(myVotes?.voterName || local?.voterName),
  );
  const [allocations, setAllocations] = useState<Record<string, number>>(
    myVotes?.hasVoted ? myVotes.allocations : local?.allocations ?? {},
  );
  const [hasEverSaved, setHasEverSaved] = useState(
    Boolean(myVotes?.hasVoted || local?.hasVoted),
  );
  const [error, setError] = useState('');
  const [saveStatus, setSaveStatus] = useState<'idle' | 'saving' | 'saved'>(
    myVotes?.hasVoted || local?.hasVoted ? 'saved' : 'idle',
  );
  const debounceRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const t = getTheme(event.config.theme);

  // Sync server myVotes if it resolves after mount and local state hasn't been set
  useEffect(() => {
    if (myVotes?.hasVoted) {
      setHasEverSaved(true);
      if (!voterName && myVotes.voterName) {
        setVoterName(myVotes.voterName);
        setNameConfirmed(true);
      }
    }
  }, [myVotes?.hasVoted, myVotes?.voterName, voterName]);

  // Prune allocations for options that were deleted while voting is open
  useEffect(() => {
    if (options.length === 0) return;
    const validIds = new Set(options.map((o) => o.id));
    setAllocations((prev) => {
      const staleKeys = Object.keys(prev).filter((id) => !validIds.has(id));
      if (staleKeys.length === 0) return prev;
      const cleaned = { ...prev };
      for (const key of staleKeys) {
        delete cleaned[key];
      }
      return cleaned;
    });
  }, [options]);

  // Persist session to localStorage on changes
  useEffect(() => {
    saveSession(event.id, { voterName, allocations, hasVoted: saveStatus === 'saved' });
  }, [event.id, voterName, allocations, saveStatus]);

  const totalAllocated = Object.values(allocations).reduce((sum, v) => sum + v, 0);
  const remaining = event.config.votesPerAttendee - totalAllocated;

  const mutation = useMutation({
    mutationFn: (vars: { name: string; allocs: Record<string, number> }) =>
      api.submitVotes(event.id, { voterName: vars.name, allocations: vars.allocs }, fingerprint),
    onSuccess: (data) => {
      const nextTotal = Object.values(data.allocations).reduce((sum, v) => sum + v, 0);
      setHasEverSaved(nextTotal > 0);
      setSaveStatus('saved');
      setError('');
      queryClient.invalidateQueries({ queryKey: ['myVotes', event.id] });
    },
    onError: (err: Error) => {
      setSaveStatus('idle');
      if (err instanceof ApiError && err.status === 409) {
        setError('Voting has closed. Your votes were not submitted.');
      } else if (err instanceof ApiError && err.status === 410) {
        setError('This event has expired.');
      } else {
        setError(err instanceof ApiError ? err.message : 'Failed to save votes. Check your connection.');
      }
    },
  });

  // Auto-submit with debounce
  const scheduleSubmit = useCallback(
    (name: string, allocs: Record<string, number>, allowEmpty = false) => {
      if (debounceRef.current) clearTimeout(debounceRef.current);
      const total = Object.values(allocs).reduce((sum, v) => sum + v, 0);
      if (!name.trim() || (total === 0 && !allowEmpty)) return;
      setSaveStatus('saving');
      debounceRef.current = setTimeout(() => {
        mutation.mutate({ name: name.trim(), allocs });
      }, 1500);
    },
    [mutation.mutate],
  );

  // Cleanup debounce on unmount
  useEffect(() => {
    return () => {
      if (debounceRef.current) clearTimeout(debounceRef.current);
    };
  }, []);

  const addVote = (optionId: string) => {
    if (remaining <= 0) return;
    const next = { ...allocations, [optionId]: (allocations[optionId] || 0) + 1 };
    setAllocations(next);
    scheduleSubmit(voterName, next);
  };

  const removeVote = (optionId: string) => {
    const current = allocations[optionId] || 0;
    if (current <= 0) return;
    const next = { ...allocations, [optionId]: current - 1 };
    if (next[optionId] === 0) delete next[optionId];
    setAllocations(next);
    scheduleSubmit(voterName, next, hasEverSaved);
  };

  return (
    <div className={`min-h-screen ${t.gradient} p-4 pb-20`}>
      <div className="max-w-lg mx-auto">
        {/* Header */}
        <div className="text-center mb-6 pt-4">
          <h1 className="text-2xl font-bold text-white">{event.name}</h1>
          <p className="text-white/80 text-sm mt-1">
            You have {event.config.votesPerAttendee} vote{event.config.votesPerAttendee !== 1 ? 's' : ''} to allocate
          </p>
        </div>

        {/* Participant Entry Section (when participant submissions are enabled) */}
        {event.config.allowParticipantEntries && (
          <ParticipantEntrySection
            event={event}
            options={options}
            fingerprint={fingerprint}
            queryClient={queryClient}
            onSelectPhoto={onSelectPhoto}
          />
        )}

        {/* Voter name */}
        {nameConfirmed ? (
          <div className={`${t.nameBar} rounded-xl px-4 py-3 mb-4 flex items-center justify-between`}>
            <span className="text-white font-medium">{voterName}</span>
          </div>
        ) : (
          <div className="bg-white rounded-xl p-4 mb-4 shadow-lg">
            <label className="block text-sm font-medium text-gray-700 mb-1">Your Name</label>
            <form
              onSubmit={(e) => {
                e.preventDefault();
                if (voterName.trim()) setNameConfirmed(true);
              }}
              className="flex gap-2"
            >
              <input
                type="text"
                value={voterName}
                onChange={(e) => setVoterName(e.target.value)}
                placeholder="Enter your name to vote"
                maxLength={100}
                autoFocus
                className={`flex-1 border border-gray-300 rounded-lg px-3 py-2 ${t.focusBorder} focus:outline-none`}
              />
              <button
                type="submit"
                disabled={!voterName.trim()}
                className={`px-4 py-2 ${t.buttonPrimary} text-white rounded-lg font-medium disabled:opacity-40 transition-colors`}
              >
                Join
              </button>
            </form>
          </div>
        )}

        {/* Vote allocation — only visible after name is confirmed */}
        {nameConfirmed ? (
          <>
            <div className="space-y-3 mb-4">
              {options.map((option) => (
                <div key={option.id} className="bg-white rounded-xl p-4 shadow-lg">
                  <div className="flex items-center justify-between gap-3">
                    <EntryThumbnail
                      photoUrl={option.photoUrl}
                      title={option.title}
                      description={option.description}
                      onSelect={onSelectPhoto}
                      size="md"
                    />
                    <div className="flex-1 min-w-0">
                      <h3 className="font-semibold text-gray-900">{option.title}</h3>
                      {option.isOwner && (
                        <span className="inline-block text-xs bg-indigo-100 text-indigo-700 font-medium px-2 py-0.5 rounded-full mt-0.5">
                          Your entry
                        </span>
                      )}
                      {option.description && (
                        <p className="text-sm text-gray-500 mt-0.5">{option.description}</p>
                      )}
                    </div>
                    <div className="flex items-center gap-2">
                      <button
                        onClick={() => removeVote(option.id)}
                        disabled={!allocations[option.id]}
                        className="w-9 h-9 rounded-full bg-gray-100 text-gray-600 font-bold text-lg flex items-center justify-center hover:bg-gray-200 disabled:opacity-30 transition-colors"
                      >
                        −
                      </button>
                      <span className="w-8 text-center font-bold text-lg tabular-nums">
                        {allocations[option.id] || 0}
                      </span>
                      <button
                        onClick={() => addVote(option.id)}
                        disabled={remaining <= 0}
                        className={`w-9 h-9 rounded-full ${t.votePlus} font-bold text-lg flex items-center justify-center disabled:opacity-30 transition-colors`}
                      >
                        +
                      </button>
                    </div>
                  </div>
                </div>
              ))}
              {options.length === 0 && (
                <div className="bg-white/10 rounded-xl p-6 text-center text-white/80 text-sm">
                  No entries have been added yet.
                </div>
              )}
            </div>

            {/* Reset button */}
            {totalAllocated > 0 && (
              <div className="text-center mb-3">
                <button
                  onClick={() => {
                    setAllocations({});
                    clearSession(event.id);
                    if (debounceRef.current) clearTimeout(debounceRef.current);
                    if (hasEverSaved && voterName.trim()) {
                      scheduleSubmit(voterName, {}, true);
                    } else {
                      setSaveStatus('idle');
                    }
                  }}
                  className="text-white/70 hover:text-white text-sm underline"
                >
                  Reset All Votes
                </button>
              </div>
            )}
          </>
        ) : (
          <div className="text-center py-8">
            <p className="text-white/70 text-lg">Enter your name and tap Join to start voting</p>
          </div>
        )}

        {/* Error */}
        {error && (
          <div className="bg-red-100 border border-red-300 text-red-700 rounded-xl p-3 mb-3 text-center text-sm">
            {error}
          </div>
        )}

        {/* Sticky bottom bar — remaining votes + save status */}
        {nameConfirmed && (
          <div className="fixed bottom-0 left-0 right-0 bg-white/95 backdrop-blur-sm border-t border-gray-200 px-4 py-3 flex items-center justify-between z-40 safe-area-pb">
            <span
              className={`inline-block px-4 py-1 rounded-full text-sm font-medium ${
                remaining > 0 ? t.badgeLight : 'bg-green-100 text-green-700'
              }`}
            >
              {remaining > 0 ? `${remaining} vote${remaining !== 1 ? 's' : ''} remaining` : 'All votes allocated!'}
            </span>
            <span className="text-sm">
              {saveStatus === 'saving' && <span className="text-gray-400 animate-pulse">Saving...</span>}
              {saveStatus === 'saved' && <span className="text-green-600 font-medium">✓ Saved</span>}
            </span>
          </div>
        )}
      </div>
    </div>
  );
}
