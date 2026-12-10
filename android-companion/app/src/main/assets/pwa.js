(function (root, factory) {
  if (typeof module === 'object' && module.exports) {
    module.exports = factory();
  } else {
    root.WardenPWA = factory();
  }
}(typeof globalThis !== 'undefined' ? globalThis : this, function () {
  /**
   * Returns accurate platform-specific installation instructions when native
   * beforeinstallprompt is unavailable.
   */
  function getInstallGuidance(opts) {
    const o = opts || {};
    const ua = String(o.userAgent || '');
    const isSecure = o.isSecureContext !== false;
    const isStandalone = Boolean(o.isStandalone);

    if (isStandalone) {
      return {
        canPrompt: false,
        status: 'installed',
        message: 'Warden is already running in installed app mode.'
      };
    }
    if (!isSecure) {
      return {
        canPrompt: false,
        status: 'insecure',
        message: 'Home-screen install requires HTTPS or localhost.'
      };
    }
    if (/iPhone|iPad|iPod/i.test(ua)) {
      return {
        canPrompt: false,
        status: 'manual-ios',
        message: 'On iPhone/iPad Safari: tap Share, then "Add to Home Screen".'
      };
    }
    if (/Android/i.test(ua)) {
      return {
        canPrompt: false,
        status: 'manual-android',
        message: 'On Android Chrome/Edge: open the browser menu (⋮) and choose "Install app" or "Add to Home screen".'
      };
    }
    return {
      canPrompt: false,
      status: 'manual',
      message: 'Use your browser address bar or menu ("Install app" / "Add to Home Screen") over HTTPS or localhost.'
    };
  }

  /**
   * Manages PWA install prompt capture, standalone status, online/offline state,
   * and service worker registration/updates.
   */
  function createPwaManager(options) {
    const opts = options || {};
    const win = opts.win !== undefined ? opts.win : (typeof window !== 'undefined' ? window : null);
    const nav = opts.nav !== undefined ? opts.nav : (typeof navigator !== 'undefined' ? navigator : null);
    const onStateChange = typeof opts.onStateChange === 'function' ? opts.onStateChange : function () {};

    let deferredPrompt = null;
    let swRegistration = null;
    let swStatus = nav && 'serviceWorker' in nav ? 'idle' : 'unsupported';
    let updateReady = false;
    let online = nav && typeof nav.onLine === 'boolean' ? nav.onLine : true;

    function detectStandalone() {
      const displayStandalone = Boolean(
        win && typeof win.matchMedia === 'function' && win.matchMedia('(display-mode: standalone)').matches
      );
      const iosStandalone = Boolean(nav && nav.standalone === true);
      return displayStandalone || iosStandalone;
    }

    let isInstalled = detectStandalone();

    function getState() {
      return {
        canPrompt: Boolean(deferredPrompt),
        isInstalled: isInstalled,
        online: online,
        swStatus: swStatus,
        updateReady: updateReady,
        guidance: getInstallGuidance({
          userAgent: nav ? nav.userAgent : '',
          isSecureContext: win ? win.isSecureContext !== false : true,
          isStandalone: isInstalled
        })
      };
    }

    function notify() {
      const snapshot = getState();
      onStateChange(snapshot);
      return snapshot;
    }

    function onBeforeInstallPrompt(event) {
      if (event && typeof event.preventDefault === 'function') {
        event.preventDefault();
      }
      deferredPrompt = event;
      notify();
    }

    function onAppInstalled() {
      deferredPrompt = null;
      isInstalled = true;
      notify();
    }

    function onOnline() {
      online = true;
      notify();
    }

    function onOffline() {
      online = false;
      notify();
    }

    function init() {
      if (win && typeof win.addEventListener === 'function') {
        win.addEventListener('beforeinstallprompt', onBeforeInstallPrompt);
        win.addEventListener('appinstalled', onAppInstalled);
        win.addEventListener('online', onOnline);
        win.addEventListener('offline', onOffline);
      }
      if (win && typeof win.matchMedia === 'function') {
        const mq = win.matchMedia('(display-mode: standalone)');
        if (mq && typeof mq.addEventListener === 'function') {
          mq.addEventListener('change', function (ev) {
            isInstalled = Boolean(ev.matches) || Boolean(nav && nav.standalone === true);
            notify();
          });
        }
      }
      return notify();
    }

    async function promptInstall() {
      if (deferredPrompt && typeof deferredPrompt.prompt === 'function') {
        const promptEvent = deferredPrompt;
        deferredPrompt = null;
        await promptEvent.prompt();
        let outcome = 'dismissed';
        if (promptEvent.userChoice) {
          try {
            const choice = await promptEvent.userChoice;
            if (choice && choice.outcome) outcome = choice.outcome;
          } catch (_err) {
            // Ignore userChoice rejection.
          }
        }
        if (outcome === 'accepted') {
          isInstalled = true;
        }
        notify();
        return {
          prompted: true,
          outcome: outcome,
          message: outcome === 'accepted'
            ? 'Warden installation accepted.'
            : 'Install prompt dismissed. You can install anytime from the header or browser menu.'
        };
      }
      const guidance = getInstallGuidance({
        userAgent: nav ? nav.userAgent : '',
        isSecureContext: win ? win.isSecureContext !== false : true,
        isStandalone: isInstalled
      });
      return {
        prompted: false,
        outcome: guidance.status,
        message: guidance.message
      };
    }

    async function registerServiceWorker(swPath) {
      const path = swPath || './sw.js';
      if (!nav || !('serviceWorker' in nav) || typeof nav.serviceWorker.register !== 'function') {
        swStatus = 'unsupported';
        return notify();
      }
      swStatus = 'registering';
      notify();
      try {
        const reg = await nav.serviceWorker.register(path);
        swRegistration = reg;
        if (reg && reg.waiting) {
          updateReady = true;
          swStatus = 'update-available';
        } else {
          swStatus = 'ready';
        }
        if (reg && typeof reg.addEventListener === 'function') {
          reg.addEventListener('updatefound', function () {
            const installing = reg.installing;
            if (!installing || typeof installing.addEventListener !== 'function') return;
            installing.addEventListener('statechange', function () {
              if (installing.state === 'installed' && nav.serviceWorker.controller) {
                updateReady = true;
                swStatus = 'update-available';
                notify();
              }
            });
          });
        }
        return notify();
      } catch (_err) {
        swStatus = 'error';
        return notify();
      }
    }

    function applyUpdate() {
      if (swRegistration && swRegistration.waiting && typeof swRegistration.waiting.postMessage === 'function') {
        swRegistration.waiting.postMessage({ type: 'SKIP_WAITING' });
        return true;
      }
      return false;
    }

    return {
      init: init,
      promptInstall: promptInstall,
      registerServiceWorker: registerServiceWorker,
      applyUpdate: applyUpdate,
      getState: getState
    };
  }

  return {
    getInstallGuidance: getInstallGuidance,
    createPwaManager: createPwaManager
  };
}));
