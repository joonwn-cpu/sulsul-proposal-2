import React, { useEffect, useMemo, useRef, useState } from 'react';
import { User, onAuthStateChanged } from 'firebase/auth';
import {
  AlertTriangle,
  BellRing,
  CheckCircle2,
  Loader2,
  Trash2,
  X,
} from 'lucide-react';
import {
  addSuggestion,
  calculateBreweryStats,
  deleteSuggestion,
  getOfflineQueue,
  getStoredSuggestions,
  getStoredWorkers,
  registerProcessExampleSuggestions,
  resetBreweryData,
  subscribeBreweryStore,
  syncOfflineQueue,
  updateSuggestionContent,
  updateSuggestionDeadlineAlert,
  updateSuggestionStatus,
} from './lib/breweryStore';
import { PROCESS_EXAMPLE_SUGGESTIONS } from './data/mockBreweryData';
import {
  auth,
  signInWithGoogle,
  signOutFirebase,
} from './lib/firebase/client';
import {
  FirestoreUserProfile,
  emailToWorkerId,
  ensureUserProfile,
  isBootstrappedAdminUser,
  isPasswordAuthUser,
  mapProfileToBreweryWorker,
  subscribeUserProfiles,
} from './lib/firebase/auth';
import {
  createSuggestionInFirestore,
  deleteSuggestionInFirestore,
  subscribeFirestoreSuggestions,
  syncProcessExampleSuggestionsToFirestore,
  updateSuggestionContentInFirestore,
  updateSuggestionInFirestore,
} from './lib/firebase/suggestionsFirestore';
import {
  BrowserNotificationPermissionState,
  getBrowserNotificationPermission,
  getDeadlineAlertInfo,
  getTodayLocalDateStr,
  requestBrowserNotificationPermission,
  sendDeadlineBrowserNotification,
} from './lib/deadlineAlert';
import {
  AttachmentItem,
  BreweryProcess,
  BreweryWorker,
  Suggestion,
  SuggestionCategory,
  SuggestionStatus,
} from './types/brewery';
import { HeaderNav } from './components/HeaderNav';
import { MobileWorkerView } from './components/MobileWorkerView';
import { AdminDashboardView } from './components/AdminDashboardView';
import { PrdDocsViewer } from './components/PrdDocsViewer';
import { NewSuggestionModal } from './components/NewSuggestionModal';
import { SuggestionDetailModal } from './components/SuggestionDetailModal';
import { EmployeeAuthScreen } from './components/EmployeeAuthScreen';
import { PasswordChangeModal } from './components/PasswordChangeModal';
import { WorkerAccountManagerModal } from './components/WorkerAccountManagerModal';

export default function App() {
  const [activeTab, setActiveTab] = useState<'mobile' | 'admin' | 'docs'>('mobile');
  const [localSuggestions, setLocalSuggestions] = useState<Suggestion[]>(getStoredSuggestions());
  const [cloudSuggestions, setCloudSuggestions] = useState<Suggestion[]>([]);
  const [storedWorkers, setStoredWorkers] = useState<BreweryWorker[]>(getStoredWorkers());

  // Firebase 인증 & 사용자 프로필 상태
  const [firebaseUser, setFirebaseUser] = useState<User | null>(null);
  const [authReady, setAuthReady] = useState<boolean>(false);
  const [currentProfile, setCurrentProfile] = useState<FirestoreUserProfile | null>(null);
  const [userProfiles, setUserProfiles] = useState<FirestoreUserProfile[]>([]);
  const [cloudSuggestionsLoaded, setCloudSuggestionsLoaded] = useState<boolean>(false);
  const [firestoreError, setFirestoreError] = useState<Error | null>(null);

  const [isOffline, setIsOffline] = useState<boolean>(false);
  const [hasWatermark, setHasWatermark] = useState<boolean>(true);

  // 모달 상태
  const [isNewModalOpen, setIsNewModalOpen] = useState<boolean>(false);
  const [selectedSuggestion, setSelectedSuggestion] = useState<Suggestion | null>(null);
  const [openModalInEditMode, setOpenModalInEditMode] = useState<boolean>(false);
  const [deleteTarget, setDeleteTarget] = useState<Suggestion | null>(null);
  const [isDeletingSuggestion, setIsDeletingSuggestion] = useState<boolean>(false);
  const [deleteErrorMessage, setDeleteErrorMessage] = useState<string | null>(null);
  const [isPasswordModalOpen, setIsPasswordModalOpen] = useState<boolean>(false);
  const [isAccountManagerOpen, setIsAccountManagerOpen] = useState<boolean>(false);

  // 일반 안내 토스트 (window.alert 대체)
  const [infoToast, setInfoToast] = useState<string | null>(null);

  // 긴급 알림 푸시 토스트 (F-03)
  const [urgentAlertMessage, setUrgentAlertMessage] = useState<{
    id: string;
    title: string;
    category: string;
    author: string;
  } | null>(null);

  // 처리 기한 임박 푸시/경고 토스트
  const [deadlineToastAlert, setDeadlineToastAlert] = useState<{
    id: string;
    title: string;
    dDayLabel: string;
    dueDate: string;
    browserPushSent: boolean;
    extraCount: number;
  } | null>(null);

  const [notificationPermission, setNotificationPermission] =
    useState<BrowserNotificationPermissionState>(() => getBrowserNotificationPermission());

  const notifiedDeadlineKeysRef = useRef<Set<string>>(new Set());
  const initialTabSyncedForUidRef = useRef<string | null>(null);

  const showInfoToast = (message: string) => {
    setInfoToast(message);
    setTimeout(() => {
      setInfoToast(prev => (prev === message ? null : prev));
    }, 4500);
  };

  // 실시간 로컬 스토어 구독
  useEffect(() => {
    const unsubscribe = subscribeBreweryStore(() => {
      setLocalSuggestions(getStoredSuggestions());
      setStoredWorkers(getStoredWorkers());
    });
    return () => unsubscribe();
  }, []);

  // Firebase Auth 상태 구독
  useEffect(() => {
    const unsubscribe = onAuthStateChanged(auth, user => {
      setFirebaseUser(user);
      setAuthReady(true);
      if (!user) {
        setCloudSuggestions([]);
        setCloudSuggestionsLoaded(false);
        setCurrentProfile(null);
        setUserProfiles([]);
        setIsPasswordModalOpen(false);
        setIsAccountManagerOpen(false);
        initialTabSyncedForUidRef.current = null;
      }
    });
    return () => unsubscribe();
  }, []);

  // 인증 완료 후 사용자 프로필 보장 및 실시간 구독
  useEffect(() => {
    if (!authReady || !firebaseUser) return;

    let cancelled = false;

    void ensureUserProfile(firebaseUser)
      .then(profile => {
        if (!cancelled) {
          setCurrentProfile(profile);
        }
      })
      .catch(err => {
        if (!cancelled && err instanceof Error) {
          setFirestoreError(err);
        }
      });

    const unsubProfiles = subscribeUserProfiles(
      firebaseUser,
      profiles => {
        setUserProfiles(profiles);
      },
      profile => {
        if (profile) {
          setCurrentProfile(profile);
        }
      },
      err => {
        setFirestoreError(err);
      }
    );

    const unsubSuggestions = subscribeFirestoreSuggestions(
      firebaseUser,
      items => {
        setCloudSuggestions(items);
        setCloudSuggestionsLoaded(true);
      },
      err => {
        setFirestoreError(err);
      }
    );

    return () => {
      cancelled = true;
      unsubProfiles();
      unsubSuggestions();
    };
  }, [authReady, firebaseUser]);

  // 로그인 직후 권한에 따라 기본 탭 자동 전환 (파트장·반장·관리자 -> 관리자 대시보드, 일반 담당 -> 현장 모바일)
  useEffect(() => {
    if (!firebaseUser || !currentProfile) return;
    if (initialTabSyncedForUidRef.current === firebaseUser.uid) return;
    initialTabSyncedForUidRef.current = firebaseUser.uid;
    if (
      currentProfile.role === 'ADMIN' ||
      currentProfile.role === 'TEAM_LEADER' ||
      currentProfile.role === 'PART_LEADER'
    ) {
      setActiveTab('admin');
    } else {
      setActiveTab('mobile');
    }
  }, [firebaseUser, currentProfile]);

  // 클라우드(Firestore) 제안과 로컬 시뮬레이션 제안 병합
  const cloudSuggestionIds = useMemo(
    () => new Set(cloudSuggestions.map(item => item.id)),
    [cloudSuggestions]
  );

  // 관리자 최초 접속 시 8개 공정 제안 예시를 Firestore에 1회 자동 동기화
  const firestoreExampleSyncRef = useRef<boolean>(false);
  useEffect(() => {
    if (!firebaseUser || !cloudSuggestionsLoaded || isOffline) return;
    const isAdminUser = isBootstrappedAdminUser(firebaseUser) || currentProfile?.role === 'ADMIN';
    if (!isAdminUser) return;
    if (firestoreExampleSyncRef.current) return;
    if (localStorage.getItem('sulsul_firestore_examples_synced_v1') === '1') return;

    firestoreExampleSyncRef.current = true;
    void syncProcessExampleSuggestionsToFirestore(
      PROCESS_EXAMPLE_SUGGESTIONS,
      cloudSuggestionIds,
      firebaseUser,
      isAdminUser
    )
      .then(() => {
        localStorage.setItem('sulsul_firestore_examples_synced_v1', '1');
      })
      .catch(err => {
        firestoreExampleSyncRef.current = false;
        console.warn('공정별 제안 예시 Firestore 동기화 대기:', err);
      });
  }, [firebaseUser, cloudSuggestionsLoaded, currentProfile, isOffline, cloudSuggestionIds]);

  const suggestions = useMemo(() => {
    if (cloudSuggestions.length === 0) return localSuggestions;
    const cloudMap = new Map(cloudSuggestions.map(item => [item.id, item]));
    const merged: Suggestion[] = [...cloudSuggestions];
    localSuggestions.forEach(item => {
      if (!cloudMap.has(item.id)) {
        merged.push(item);
      }
    });
    return merged;
  }, [cloudSuggestions, localSuggestions]);

  // 인증된 실제 직원 기준 currentUser 계산
  const currentUser: BreweryWorker = useMemo(() => {
    if (currentProfile) {
      const count = suggestions.filter(s => s.authorId === currentProfile.workerId).length;
      return mapProfileToBreweryWorker(currentProfile, count);
    }

    const fallbackId = firebaseUser
      ? isBootstrappedAdminUser(firebaseUser)
        ? 'ADMIN01'
        : emailToWorkerId(firebaseUser.email, firebaseUser.uid)
      : '1455';

    return {
      id: fallbackId,
      name:
        firebaseUser?.displayName ||
        (isBootstrappedAdminUser(firebaseUser) ? '허준원 관리자' : `직원 ${fallbackId}`),
      process: isBootstrappedAdminUser(firebaseUser) ? 'ADMIN' : 'RFC',
      role: isBootstrappedAdminUser(firebaseUser) ? 'ADMIN' : 'WORKER',
      phone: '-',
      isFirstLogin: false,
      suggestionCount: 0,
    };
  }, [currentProfile, firebaseUser, suggestions]);

  // Firestore 실제 등록 계정을 우선으로 하여 workers 목록 구성
  const workers: BreweryWorker[] = useMemo(() => {
    const countByWorkerId = new Map<string, number>();
    suggestions.forEach(s => {
      countByWorkerId.set(s.authorId, (countByWorkerId.get(s.authorId) || 0) + 1);
    });

    const realWorkers = userProfiles.map(profile =>
      mapProfileToBreweryWorker(profile, countByWorkerId.get(profile.workerId) || 0)
    );

    const existingIds = new Set(realWorkers.map(w => w.id));
    if (!existingIds.has(currentUser.id)) {
      realWorkers.unshift(currentUser);
      existingIds.add(currentUser.id);
    }

    const merged: BreweryWorker[] = [...realWorkers];
    storedWorkers.forEach(w => {
      if (!existingIds.has(w.id)) {
        merged.push({
          ...w,
          suggestionCount: countByWorkerId.get(w.id) || 0,
        });
      }
    });
    return merged;
  }, [userProfiles, currentUser, storedWorkers, suggestions]);

  // 처리 기한 임박 제안 감지 시 브라우저 푸시 알림 및 대시보드 경고 토스트 발송
  useEffect(() => {
    if (!firebaseUser) return;
    const todayStr = getTodayLocalDateStr();
    const imminentEntries = suggestions
      .map(s => ({ suggestion: s, info: getDeadlineAlertInfo(s) }))
      .filter(entry => entry.info.shouldTriggerAlert);

    const newlyImminent = imminentEntries.filter(({ suggestion, info }) => {
      const key = `${suggestion.id}:${todayStr}:${suggestion.dueDate || ''}:${info.daysRemaining ?? 'none'}`;
      if (notifiedDeadlineKeysRef.current.has(key)) return false;
      notifiedDeadlineKeysRef.current.add(key);
      return true;
    });

    if (newlyImminent.length === 0) return;

    let pushedAny = false;
    newlyImminent.forEach(({ suggestion, info }) => {
      if (sendDeadlineBrowserNotification(suggestion, info)) {
        pushedAny = true;
      }
    });

    const primary = newlyImminent[0];
    setDeadlineToastAlert({
      id: primary.suggestion.id,
      title: primary.suggestion.title,
      dDayLabel: primary.info.dDayLabel,
      dueDate: primary.suggestion.dueDate || '-',
      browserPushSent: pushedAny,
      extraCount: Math.max(0, imminentEntries.length - 1),
    });

    const timer = setTimeout(() => {
      setDeadlineToastAlert(null);
    }, 8000);
    return () => clearTimeout(timer);
  }, [suggestions, firebaseUser]);

  const activeSelectedSuggestion = selectedSuggestion
    ? suggestions.find(s => s.id === selectedSuggestion.id) || selectedSuggestion
    : null;

  const stats = calculateBreweryStats(suggestions, workers);
  const offlineQueue = getOfflineQueue();

  const isSuperAdmin = isBootstrappedAdminUser(firebaseUser);
  const canManageAccounts = isSuperAdmin || currentUser.role === 'ADMIN';
  const canChangePassword = isPasswordAuthUser(firebaseUser);
  const mustChangePasswordNow = Boolean(
    firebaseUser && canChangePassword && currentProfile?.isFirstLogin
  );

  // 신규 제안 등록 (F-02 & F-03)
  const handleCreateSuggestion = (data: {
    title: string;
    description: string;
    category: SuggestionCategory;
    process: BreweryProcess;
    locationDetail: string;
    isUrgent: boolean;
    urgencyReason?: string;
    attachments: AttachmentItem[];
    quickTags: string[];
    audioTranscript?: string;
  }) => {
    const created = addSuggestion(
      {
        title: data.title,
        description: data.description,
        category: data.category,
        process: data.process,
        locationDetail: data.locationDetail,
        ownerUid: firebaseUser?.uid,
        authorId: currentUser.id,
        authorName: currentUser.name,
        authorProcess: currentUser.process,
        status: 'PENDING',
        isUrgent: data.isUrgent,
        urgencyReason: data.urgencyReason,
        attachments: data.attachments,
        quickTags: data.quickTags,
        audioTranscript: data.audioTranscript,
      },
      isOffline
    );

    if (firebaseUser && !isOffline) {
      void createSuggestionInFirestore(created, firebaseUser).catch(err => {
        if (err instanceof Error) setFirestoreError(err);
      });
    }

    if (data.isUrgent) {
      setUrgentAlertMessage({
        id: created.id,
        title: created.title,
        category: created.category === 'BREAKDOWN_REPAIR' ? '고장정비' : '위험성평가',
        author: currentUser.name,
      });

      setTimeout(() => {
        setUrgentAlertMessage(null);
      }, 7000);
    }
  };

  // 상태 변경 및 관리자 할당 (F-05)
  const handleUpdateStatus = (
    suggestionId: string,
    newStatus: SuggestionStatus,
    comment?: string,
    assignedTo?: string,
    assignedToId?: string,
    dueDate?: string,
    deadlineAlertEnabled?: boolean,
    deadlineAlertDays?: number
  ) => {
    const updated = updateSuggestionStatus(
      suggestionId,
      newStatus,
      currentUser.name,
      currentUser.id,
      comment,
      assignedTo,
      assignedToId,
      dueDate,
      deadlineAlertEnabled,
      deadlineAlertDays
    );

    if (
      firebaseUser &&
      !isOffline &&
      cloudSuggestionIds.has(suggestionId) &&
      (isSuperAdmin || currentUser.role === 'ADMIN')
    ) {
      void updateSuggestionInFirestore(suggestionId, {
        status: newStatus,
        assignedTo,
        assignedToId,
        dueDate,
        deadlineAlertEnabled,
        deadlineAlertDays,
        adminFeedback: comment,
        completedAt: updated?.completedAt,
      }).catch(err => {
        if (err instanceof Error) setFirestoreError(err);
      });
    }
  };

  // 개별 제안 처리 기한 임박 '알림 설정' 토글 및 임박 기준 업데이트
  const handleToggleDeadlineAlert = async (
    suggestionId: string,
    enabled: boolean,
    alertDaysBefore?: number,
    dueDate?: string
  ) => {
    if (enabled && notificationPermission === 'default') {
      const perm = await requestBrowserNotificationPermission();
      setNotificationPermission(perm);
    } else {
      setNotificationPermission(getBrowserNotificationPermission());
    }
    updateSuggestionDeadlineAlert(suggestionId, enabled, alertDaysBefore, dueDate);

    if (firebaseUser && !isOffline && cloudSuggestionIds.has(suggestionId)) {
      const target = suggestions.find(s => s.id === suggestionId);
      const isTerminal = target?.status === 'COMPLETED' || target?.status === 'REJECTED';
      if (canManageAccounts || !isTerminal) {
        void updateSuggestionInFirestore(suggestionId, {
          deadlineAlertEnabled: enabled,
          deadlineAlertDays: alertDaysBefore,
          dueDate,
        }).catch(err => {
          if (err instanceof Error) setFirestoreError(err);
        });
      }
    }
  };

  // 제안 작성자 본인 여부 확인 (Firestore ownerUid 우선, 로컬 전용 항목은 authorId 기준)
  const isSuggestionOwner = (suggestion: Suggestion): boolean => {
    if (suggestion.ownerUid && firebaseUser) {
      return suggestion.ownerUid === firebaseUser.uid;
    }
    return suggestion.authorId === currentUser.id;
  };

  // 제안 삭제 권한 확인 (본인 작성 제안 또는 관리자)
  const canDeleteSuggestion = (suggestion: Suggestion): boolean => {
    return canManageAccounts || isSuggestionOwner(suggestion);
  };

  // 제안 내용 수정 권한 확인 (작성자 본인이며 완료/반려 전 상태)
  const canEditSuggestion = (suggestion: Suggestion): boolean => {
    return (
      isSuggestionOwner(suggestion) &&
      suggestion.status !== 'COMPLETED' &&
      suggestion.status !== 'REJECTED'
    );
  };

  const handleOpenSuggestionDetail = (item: Suggestion, editMode = false) => {
    setOpenModalInEditMode(Boolean(editMode && canEditSuggestion(item)));
    setSelectedSuggestion(item);
  };

  const handleUpdateContent = async (
    suggestionId: string,
    updates: {
      title: string;
      description: string;
      category: SuggestionCategory;
      process: BreweryProcess;
      locationDetail: string;
      isUrgent: boolean;
      urgencyReason: string;
      quickTags: string[];
    }
  ): Promise<{ ok: boolean; error?: string }> => {
    const target = suggestions.find(s => s.id === suggestionId);
    if (!target || !canEditSuggestion(target)) {
      return {
        ok: false,
        error: '본인이 작성한 진행 중 제안만 수정할 수 있습니다.',
      };
    }

    const existsInCloud = cloudSuggestionIds.has(suggestionId);
    if (existsInCloud && isOffline) {
      return {
        ok: false,
        error: '오프라인 상태에서는 서버에 저장된 제안을 수정할 수 없습니다.',
      };
    }

    try {
      if (firebaseUser && existsInCloud) {
        await updateSuggestionContentInFirestore(suggestionId, updates);
      }
      updateSuggestionContent(suggestionId, updates, currentUser.name, currentUser.id);
      setOpenModalInEditMode(false);
      showInfoToast(`제안(${suggestionId}) 내용이 수정되었습니다.`);
      return { ok: true };
    } catch (err) {
      const msg =
        err instanceof Error && err.message.includes('permission')
          ? '수정 권한이 없습니다. 본인 작성 제안인지, 완료/반려 상태가 아닌지 확인해 주세요.'
          : '제안 수정 중 오류가 발생했습니다. 잠시 후 다시 시도해 주세요.';
      return { ok: false, error: msg };
    }
  };

  const getDeleteRoleLabel = (suggestion: Suggestion): string => {
    if (isSuggestionOwner(suggestion)) return '작성자 본인 권한';
    if (canManageAccounts) return '관리자 권한';
    return '권한 없음';
  };

  const handleRequestDeleteSuggestion = (suggestion: Suggestion) => {
    if (!canDeleteSuggestion(suggestion)) {
      showInfoToast('본인이 등록한 제안 또는 관리자만 삭제할 수 있습니다.');
      return;
    }
    setDeleteErrorMessage(null);
    setDeleteTarget(suggestion);
  };

  const handleConfirmDeleteSuggestion = async () => {
    if (!deleteTarget) return;
    if (!canDeleteSuggestion(deleteTarget)) {
      setDeleteErrorMessage('본인이 등록한 제안 또는 관리자만 삭제할 수 있습니다.');
      return;
    }

    const targetId = deleteTarget.id;
    const existsInCloud = cloudSuggestionIds.has(targetId);

    if (existsInCloud && isOffline) {
      setDeleteErrorMessage('오프라인 상태에서는 서버에 저장된 제안을 삭제할 수 없습니다.');
      return;
    }

    setIsDeletingSuggestion(true);
    setDeleteErrorMessage(null);
    try {
      if (firebaseUser && existsInCloud) {
        await deleteSuggestionInFirestore(targetId);
      }
      deleteSuggestion(targetId);
      setSelectedSuggestion(prev => (prev?.id === targetId ? null : prev));
      setDeleteTarget(null);
      showInfoToast(`제안(${targetId})이 삭제되었습니다.`);
    } catch (err) {
      const msg =
        err instanceof Error && err.message.includes('permission')
          ? '삭제 권한이 없습니다. 본인 작성 제안 또는 관리자 계정인지 확인해 주세요.'
          : '제안 삭제 중 오류가 발생했습니다. 잠시 후 다시 시도해 주세요.';
      setDeleteErrorMessage(msg);
    } finally {
      setIsDeletingSuggestion(false);
    }
  };

  const handleSignInGoogle = async () => {
    await signInWithGoogle();
  };

  const handleSignOut = async () => {
    try {
      await signOutFirebase();
    } catch (error) {
      console.error('Sign-out failed:', error);
    }
  };

  const handleRequestNotificationPermission = async () => {
    const perm = await requestBrowserNotificationPermission();
    setNotificationPermission(perm);
    if (perm === 'granted') {
      handleDispatchPushAlerts();
    }
  };

  const handleDispatchPushAlerts = () => {
    const imminentEntries = suggestions
      .map(s => ({ suggestion: s, info: getDeadlineAlertInfo(s) }))
      .filter(entry => entry.info.shouldTriggerAlert);

    if (imminentEntries.length === 0) return;

    let pushedAny = false;
    imminentEntries.forEach(({ suggestion, info }) => {
      if (sendDeadlineBrowserNotification(suggestion, info)) {
        pushedAny = true;
      }
    });

    const primary = imminentEntries[0];
    setDeadlineToastAlert({
      id: primary.suggestion.id,
      title: primary.suggestion.title,
      dDayLabel: primary.info.dDayLabel,
      dueDate: primary.suggestion.dueDate || '-',
      browserPushSent: pushedAny,
      extraCount: Math.max(0, imminentEntries.length - 1),
    });
  };

  const handleTriggerDeadlineTestAlert = async (target: Suggestion) => {
    let perm = getBrowserNotificationPermission();
    if (perm === 'default') {
      perm = await requestBrowserNotificationPermission();
      setNotificationPermission(perm);
    }

    const info = getDeadlineAlertInfo(target);
    const previewInfo = {
      ...info,
      dDayLabel: info.dDayLabel || '기한 임박 테스트',
    };
    const sent = sendDeadlineBrowserNotification(target, previewInfo, '[테스트]');

    setDeadlineToastAlert({
      id: target.id,
      title: target.title,
      dDayLabel: previewInfo.dDayLabel,
      dueDate: target.dueDate || '미설정',
      browserPushSent: sent,
      extraCount: 0,
    });
  };

  // 오프라인 큐 동기화
  const handleSyncOffline = () => {
    const queuedItems = getOfflineQueue();
    const count = syncOfflineQueue();
    if (firebaseUser && queuedItems.length > 0) {
      queuedItems.forEach(item => {
        void createSuggestionInFirestore(item, firebaseUser).catch(err => {
          if (err instanceof Error) setFirestoreError(err);
        });
      });
    }
    showInfoToast(`오프라인 보관 제안 ${count}건이 중앙 서버로 정상 동기화되었습니다.`);
  };

  // 누락된 8개 공정별 제안 예시 수동/일괄 재등록
  const handleRegisterProcessExamples = async () => {
    registerProcessExampleSuggestions();
    if (firebaseUser && !isOffline && canManageAccounts) {
      try {
        const synced = await syncProcessExampleSuggestionsToFirestore(
          PROCESS_EXAMPLE_SUGGESTIONS,
          cloudSuggestionIds,
          firebaseUser,
          true
        );
        localStorage.setItem('sulsul_firestore_examples_synced_v1', '1');
        showInfoToast(
          synced > 0
            ? `양조2팀 8개 공정 제안 예시 ${synced}건이 Firestore에 등록되었습니다.`
            : '양조2팀 8개 공정 제안 예시가 모두 등록되어 있습니다.'
        );
      } catch (err) {
        if (err instanceof Error) setFirestoreError(err);
      }
    } else {
      showInfoToast('양조2팀 8개 공정 제안 예시가 등록되었습니다.');
    }
  };

  if (firestoreError) {
    throw firestoreError;
  }

  // Firebase Auth 초기화 대기 화면
  if (!authReady) {
    return (
      <div className="min-h-screen bg-slate-100 flex items-center justify-center p-6">
        <div className="flex flex-col items-center gap-3 text-slate-600">
          <Loader2 className="w-7 h-7 animate-spin text-slate-800" />
          <p className="text-sm font-semibold">인증 상태를 확인하고 있습니다...</p>
        </div>
      </div>
    );
  }

  // 미로그인 시 사번 + 비밀번호 로그인 화면 표시
  if (!firebaseUser) {
    return <EmployeeAuthScreen onSignInGoogle={handleSignInGoogle} />;
  }

  return (
    <div
      className={`min-h-screen bg-slate-100 text-slate-900 flex flex-col relative ${
        hasWatermark ? 'plant-watermark' : ''
      }`}
    >
      {/* 화면 캡처 방지 및 사내 보안 워터마크 안내 */}
      {hasWatermark && (
        <div className="fixed inset-0 pointer-events-none z-50 flex items-center justify-center opacity-[0.035] select-none text-slate-900 rotate-[-25deg] text-xl font-black">
          [사내기밀] {currentUser.name} ({currentUser.id}) • {new Date().toLocaleDateString('ko-KR')}
        </div>
      )}

      {/* 상단 통합 네비게이션 */}
      <HeaderNav
        activeTab={activeTab}
        setActiveTab={setActiveTab}
        currentUser={currentUser}
        isOffline={isOffline}
        setIsOffline={setIsOffline}
        hasWatermark={hasWatermark}
        setHasWatermark={setHasWatermark}
        onResetData={() => {
          resetBreweryData();
          showInfoToast('로컬 임시 데이터가 초기화되었습니다.');
        }}
        urgentAlertCount={stats.statusCounts.PENDING}
        canChangePassword={canChangePassword}
        canManageAccounts={canManageAccounts}
        onOpenPasswordModal={() => setIsPasswordModalOpen(true)}
        onOpenAccountManager={() => setIsAccountManagerOpen(true)}
        onSignOut={handleSignOut}
      />

      {/* 일반 안내 토스트 */}
      {infoToast && (
        <div className="fixed bottom-5 right-5 z-50 max-w-sm bg-slate-900 text-white rounded-xl border border-slate-700 shadow-xl px-4 py-3 flex items-center gap-2.5 text-xs font-semibold">
          <CheckCircle2 className="w-4 h-4 text-emerald-400 shrink-0" />
          <span>{infoToast}</span>
          <button
            type="button"
            onClick={() => setInfoToast(null)}
            className="text-slate-400 hover:text-white ml-1 cursor-pointer"
          >
            <X className="w-3.5 h-3.5" />
          </button>
        </div>
      )}

      {/* F-03 긴급 고장/위험 알림 실시간 푸시 토스트 */}
      {urgentAlertMessage && (
        <div className="fixed top-16 right-4 z-50 max-w-sm w-full bg-slate-950 text-white rounded-2xl shadow-2xl border-2 border-rose-500 p-4">
          <div className="flex items-start justify-between gap-3">
            <div className="flex items-start gap-2.5">
              <div className="w-8 h-8 rounded-full bg-rose-600 flex items-center justify-center shrink-0">
                <AlertTriangle className="w-4 h-4 text-white" />
              </div>
              <div>
                <div className="flex items-center gap-1.5">
                  <span className="text-[10px] font-extrabold px-1.5 py-0.5 rounded bg-rose-600 text-white">
                    F-03 긴급 발송
                  </span>
                  <span className="text-xs font-bold text-rose-300">
                    {urgentAlertMessage.category} 접수
                  </span>
                </div>
                <h4 className="font-bold text-sm text-white mt-1 leading-snug">
                  {urgentAlertMessage.title}
                </h4>
                <p className="text-[11px] text-slate-400 mt-0.5">
                  작성자: {urgentAlertMessage.author} · 양조2팀 관리자·반장 알림 발송 완료
                </p>
              </div>
            </div>

            <button
              type="button"
              onClick={() => setUrgentAlertMessage(null)}
              className="text-slate-400 hover:text-white cursor-pointer"
            >
              <X className="w-4 h-4" />
            </button>
          </div>
        </div>
      )}

      {/* 처리 기한 임박 브라우저 푸시/경고 토스트 */}
      {deadlineToastAlert && (
        <div
          className={`fixed ${
            urgentAlertMessage ? 'top-44' : 'top-16'
          } right-4 z-50 max-w-sm w-full bg-amber-950 text-white rounded-2xl shadow-2xl border-2 border-amber-400 p-4`}
        >
          <div className="flex items-start justify-between gap-3">
            <div className="flex items-start gap-2.5">
              <div className="w-8 h-8 rounded-full bg-amber-500 flex items-center justify-center shrink-0">
                <BellRing className="w-4 h-4 text-slate-950" />
              </div>
              <div>
                <div className="flex items-center gap-1.5 flex-wrap">
                  <span className="text-[10px] font-extrabold px-1.5 py-0.5 rounded bg-amber-400 text-slate-950">
                    기한 임박 알림
                  </span>
                  <span className="text-xs font-bold text-amber-300">
                    {deadlineToastAlert.dDayLabel}
                  </span>
                </div>
                <h4
                  onClick={() => {
                    const found = suggestions.find(s => s.id === deadlineToastAlert.id);
                    if (found) setSelectedSuggestion(found);
                  }}
                  className="font-bold text-sm text-white mt-1 leading-snug cursor-pointer hover:underline"
                >
                  [{deadlineToastAlert.id}] {deadlineToastAlert.title}
                </h4>
                <p className="text-[11px] text-amber-200/90 mt-0.5">
                  마감일: {deadlineToastAlert.dueDate}
                  {deadlineToastAlert.extraCount > 0 && ` 외 ${deadlineToastAlert.extraCount}건 임박`}
                  {deadlineToastAlert.browserPushSent ? ' · 브라우저 푸시 전송됨' : ''}
                </p>
              </div>
            </div>

            <button
              type="button"
              onClick={() => setDeadlineToastAlert(null)}
              className="text-amber-300 hover:text-white cursor-pointer"
            >
              <X className="w-4 h-4" />
            </button>
          </div>
        </div>
      )}

      {/* 메인 뷰 컨텐츠 */}
      <main className="flex-1 p-3 sm:p-6">
        {activeTab === 'mobile' && (
          <MobileWorkerView
            suggestions={suggestions}
            currentUser={currentUser}
            currentUserUid={firebaseUser?.uid}
            isOffline={isOffline}
            onOpenNewModal={() => setIsNewModalOpen(true)}
            onSelectSuggestion={item => handleOpenSuggestionDetail(item, false)}
            onSyncOffline={handleSyncOffline}
            offlineCount={offlineQueue.length}
            canDeleteSuggestion={canDeleteSuggestion}
            onRequestDeleteSuggestion={handleRequestDeleteSuggestion}
            canEditSuggestion={canEditSuggestion}
            onEditSuggestion={item => handleOpenSuggestionDetail(item, true)}
          />
        )}

        {activeTab === 'admin' && (
          <AdminDashboardView
            stats={stats}
            suggestions={suggestions}
            workers={workers}
            currentUser={currentUser}
            onSelectSuggestion={item => handleOpenSuggestionDetail(item, false)}
            onUpdateStatus={handleUpdateStatus}
            onToggleDeadlineAlert={handleToggleDeadlineAlert}
            notificationPermission={notificationPermission}
            onRequestNotificationPermission={handleRequestNotificationPermission}
            onDispatchPushAlerts={handleDispatchPushAlerts}
            onOpenAccountManager={canManageAccounts ? () => setIsAccountManagerOpen(true) : undefined}
            onRegisterProcessExamples={canManageAccounts ? handleRegisterProcessExamples : undefined}
            realUserCount={userProfiles.length}
            canDeleteSuggestion={canDeleteSuggestion}
            onRequestDeleteSuggestion={handleRequestDeleteSuggestion}
            canEditSuggestion={canEditSuggestion}
            onEditSuggestion={item => handleOpenSuggestionDetail(item, true)}
          />
        )}

        {activeTab === 'docs' && <PrdDocsViewer />}
      </main>

      {/* F-02 신규 제안 등록 모달 */}
      {isNewModalOpen && (
        <NewSuggestionModal
          currentUser={currentUser}
          isOpen={isNewModalOpen}
          onClose={() => setIsNewModalOpen(false)}
          onSubmit={handleCreateSuggestion}
          isOffline={isOffline}
        />
      )}

      {/* 제안 상세 및 F-05 관리자 조치 모달 */}
      <SuggestionDetailModal
        suggestion={activeSelectedSuggestion}
        currentUser={currentUser}
        workers={workers}
        isOpen={!!activeSelectedSuggestion}
        isAdminView={activeTab === 'admin'}
        onClose={() => {
          setSelectedSuggestion(null);
          setOpenModalInEditMode(false);
        }}
        onUpdateStatus={handleUpdateStatus}
        onToggleDeadlineAlert={handleToggleDeadlineAlert}
        onTriggerDeadlineTestAlert={handleTriggerDeadlineTestAlert}
        canDelete={activeSelectedSuggestion ? canDeleteSuggestion(activeSelectedSuggestion) : false}
        deleteRoleLabel={activeSelectedSuggestion ? getDeleteRoleLabel(activeSelectedSuggestion) : undefined}
        onRequestDelete={handleRequestDeleteSuggestion}
        canEdit={activeSelectedSuggestion ? canEditSuggestion(activeSelectedSuggestion) : false}
        isOwner={activeSelectedSuggestion ? isSuggestionOwner(activeSelectedSuggestion) : false}
        initialEditMode={openModalInEditMode}
        onUpdateContent={handleUpdateContent}
      />

      {/* 제안 삭제 확인 모달 (작성자 본인 / 관리자 공용) */}
      {deleteTarget && (
        <div
          className="fixed inset-0 z-[70] flex items-center justify-center bg-black/60 backdrop-blur-xs p-4"
          onClick={() => {
            if (!isDeletingSuggestion) {
              setDeleteTarget(null);
              setDeleteErrorMessage(null);
            }
          }}
        >
          <div
            className="bg-white w-full max-w-md rounded-2xl shadow-2xl border border-slate-200 overflow-hidden"
            onClick={e => e.stopPropagation()}
          >
            <div className="px-5 py-4 bg-rose-50 border-b border-rose-200 flex items-center justify-between gap-2">
              <div className="flex items-center gap-2 text-rose-900">
                <div className="w-8 h-8 rounded-lg bg-rose-600 text-white flex items-center justify-center shrink-0">
                  <Trash2 className="w-4 h-4" />
                </div>
                <div>
                  <h3 className="text-sm font-black">제안 삭제 확인</h3>
                  <p className="text-[11px] font-semibold text-rose-700">
                    {getDeleteRoleLabel(deleteTarget)}
                  </p>
                </div>
              </div>
              <button
                type="button"
                disabled={isDeletingSuggestion}
                onClick={() => {
                  setDeleteTarget(null);
                  setDeleteErrorMessage(null);
                }}
                className="w-8 h-8 rounded-full hover:bg-rose-100 flex items-center justify-center text-rose-700 transition-colors cursor-pointer disabled:opacity-50"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <div className="p-5 space-y-4">
              <div className="p-3.5 rounded-xl bg-slate-50 border border-slate-200 space-y-1">
                <div className="text-[11px] font-mono font-bold text-slate-500">
                  #{deleteTarget.id} · 작성자 {deleteTarget.authorName}
                </div>
                <p className="text-sm font-bold text-slate-900 leading-snug">
                  {deleteTarget.title}
                </p>
              </div>

              <p className="text-xs text-slate-600 leading-relaxed">
                이 제안을 정말 삭제하시겠습니까? 삭제한 제안은 목록과 통계에서 즉시 제거되며 복구할 수 없습니다.
              </p>

              {deleteErrorMessage && (
                <div className="p-3 rounded-xl bg-rose-50 border border-rose-200 text-xs font-semibold text-rose-700 flex items-start gap-2">
                  <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5" />
                  <span>{deleteErrorMessage}</span>
                </div>
              )}

              <div className="flex items-center justify-end gap-2 pt-1">
                <button
                  type="button"
                  disabled={isDeletingSuggestion}
                  onClick={() => {
                    setDeleteTarget(null);
                    setDeleteErrorMessage(null);
                  }}
                  className="px-4 py-2 rounded-xl bg-slate-100 hover:bg-slate-200 text-slate-700 text-xs font-bold transition-colors cursor-pointer disabled:opacity-50"
                >
                  취소
                </button>
                <button
                  type="button"
                  disabled={isDeletingSuggestion}
                  onClick={() => void handleConfirmDeleteSuggestion()}
                  className="inline-flex items-center gap-1.5 px-4 py-2 rounded-xl bg-rose-600 hover:bg-rose-700 text-white text-xs font-bold transition-colors shadow-xs cursor-pointer disabled:opacity-60"
                >
                  {isDeletingSuggestion ? (
                    <>
                      <Loader2 className="w-3.5 h-3.5 animate-spin" />
                      <span>삭제 중...</span>
                    </>
                  ) : (
                    <>
                      <Trash2 className="w-3.5 h-3.5" />
                      <span>삭제 확인</span>
                    </>
                  )}
                </button>
              </div>
            </div>
          </div>
        </div>
      )}

      {/* F-01 최초 로그인 강제 비밀번호 변경 & 상시 비밀번호 변경 모달 */}
      <PasswordChangeModal
        isOpen={mustChangePasswordNow || isPasswordModalOpen}
        forced={mustChangePasswordNow}
        workerId={currentUser.id}
        displayName={currentUser.name}
        onClose={() => setIsPasswordModalOpen(false)}
        onSuccess={() => {
          setCurrentProfile(prev => (prev ? { ...prev, isFirstLogin: false } : prev));
          showInfoToast('비밀번호가 변경되었습니다.');
        }}
        onLogout={handleSignOut}
      />

      {/* 관리자 전용 실제 직원 사번 계정 발급 및 권한 관리 모달 */}
      <WorkerAccountManagerModal
        isOpen={isAccountManagerOpen}
        onClose={() => setIsAccountManagerOpen(false)}
        userProfiles={userProfiles}
        currentUserUid={firebaseUser.uid}
        isBootstrappedAdmin={isSuperAdmin}
        canManageAccounts={canManageAccounts}
      />
    </div>
  );
}
