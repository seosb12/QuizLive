const status =
  document.getElementById("status");

const cloud =
  document.getElementById("cloudStatus");

const url =
  document.getElementById("url");

const people =
  document.getElementById("people");

const backupStatus =
  document.getElementById("backupStatus");

const qrBox =
  document.getElementById("qrBox");

const qrImage =
  document.getElementById("qrImage");

const qrSaveStatus =
  document.getElementById("qrSaveStatus");

const startButton =
  document.querySelector(".start");

const stopButton =
  document.querySelector(".stop");

const openButton =
  document.querySelector(".open");

const backupButton =
  document.querySelector(".backup");

const restoreButton =
  document.querySelector(".restore");

const saveQrButton =
  document.querySelector(".save-qr");

const adminPinEl =
  document.getElementById("adminPin");

const versionEl =
  document.getElementById("appVersion");

const updateText =
  document.getElementById("updateText");

const updateButton =
  document.querySelector(".update");

const dataFolderButton =
  document.querySelector(".data-folder");

let statusTimer = null;
let dataOperationRunning = false;
let currentCloudflareUrl = "";

function hideQrCode() {
  currentCloudflareUrl = "";

  if (qrBox) {
    qrBox.style.display = "none";
  }

  if (qrImage) {
    qrImage.removeAttribute("src");
  }

  if (qrSaveStatus) {
    qrSaveStatus.textContent = "";
  }
}

async function showQrCode(link) {
  if (!qrBox || !qrImage) {
    console.error(
      "QR 표시 요소를 찾을 수 없습니다."
    );

    return;
  }

  try {
    const qrDataUrl =
      await window.launcher.makeQrCode(
        link
      );

    currentCloudflareUrl = link;
    qrImage.src = qrDataUrl;
    qrBox.style.display = "block";

    if (qrSaveStatus) {
      qrSaveStatus.textContent = "";
    }
  } catch (error) {
    console.error(
      "QR 코드 생성 실패:",
      error
    );

    hideQrCode();
  }
}

function makeQrFileName() {
  const now = new Date();

  const year = now.getFullYear();

  const month = String(
    now.getMonth() + 1
  ).padStart(2, "0");

  const day = String(
    now.getDate()
  ).padStart(2, "0");

  const hour = String(
    now.getHours()
  ).padStart(2, "0");

  const minute = String(
    now.getMinutes()
  ).padStart(2, "0");

  const second = String(
    now.getSeconds()
  ).padStart(2, "0");

  return (
    `SAFETY_QUIZ_QR_` +
    `${year}-${month}-${day}_` +
    `${hour}-${minute}-${second}.png`
  );
}

function saveQrCode() {
  if (
    !qrImage ||
    !qrImage.src ||
    !currentCloudflareUrl
  ) {
    if (qrSaveStatus) {
      qrSaveStatus.textContent =
        "저장할 QR 코드가 없습니다.";

      qrSaveStatus.style.color =
        "#FF5C7A";
    }

    return;
  }

  try {
    const downloadLink =
      document.createElement("a");

    downloadLink.href = qrImage.src;
    downloadLink.download =
      makeQrFileName();

    document.body.appendChild(
      downloadLink
    );

    downloadLink.click();
    downloadLink.remove();

    if (qrSaveStatus) {
      qrSaveStatus.textContent =
        "QR 코드 저장을 시작했습니다.";

      qrSaveStatus.style.color =
        "#C6FF3D";
    }
  } catch (error) {
    console.error(
      "QR 코드 저장 실패:",
      error
    );

    if (qrSaveStatus) {
      qrSaveStatus.textContent =
        "QR 코드 저장에 실패했습니다.";

      qrSaveStatus.style.color =
        "#FF5C7A";
    }
  }
}

function updateParticipantStatus(data) {
  if (!people) {
    return;
  }

  const totalPlayers =
    Number(data.totalPlayers) || 0;

  const roomCount =
    Number(data.roomCount) || 0;

  people.textContent =
    roomCount > 0
      ? `참가자 ${totalPlayers}명 · 방 ${roomCount}개`
      : "참가자 0명";

  people.style.color =
    totalPlayers > 0
      ? "#C6FF3D"
      : "#F2F3FF";
}

async function fetchLauncherStatus() {
  try {
    const data =
      await window.launcher.getLauncherStatus();

    if (!data?.success) {
      throw new Error(
        "상태 조회 실패"
      );
    }

    updateParticipantStatus(data);

    if (adminPinEl) {
      adminPinEl.textContent = data.adminPin || "------";
    }
  } catch (error) {
    if (people) {
      people.textContent =
        "서버 연결 대기 중";

      people.style.color =
        "#FFB23D";
    }
  }
}

function startStatusPolling() {
  stopStatusPolling();

  fetchLauncherStatus();

  statusTimer = setInterval(() => {
    fetchLauncherStatus();
  }, 1000);
}

function stopStatusPolling() {
  if (statusTimer) {
    clearInterval(statusTimer);
    statusTimer = null;
  }
}

function setStoppedUi() {
  stopStatusPolling();
  hideQrCode();

  if (adminPinEl) {
    adminPinEl.textContent = "------";
  }

  status.textContent =
    "● 서버 중지";

  status.style.color =
    "#FF5C7A";

  cloud.textContent =
    "Cloudflare 연결 안 됨";

  cloud.style.color =
    "#FFB23D";

  url.textContent =
    "아직 링크가 생성되지 않았습니다.";

  if (people) {
    people.textContent =
      "참가자 0명";

    people.style.color =
      "#F2F3FF";
  }
}

function setDataButtonsDisabled(
  disabled
) {
  dataOperationRunning = disabled;

  if (backupButton) {
    backupButton.disabled =
      disabled;
  }

  if (restoreButton) {
    restoreButton.disabled =
      disabled;
  }

  if (startButton) {
    startButton.disabled =
      disabled;
  }

  if (stopButton) {
    stopButton.disabled =
      disabled;
  }

  if (openButton) {
    openButton.disabled =
      disabled;
  }

  if (saveQrButton) {
    saveQrButton.disabled =
      disabled;
  }
}

if (startButton) {
  startButton.onclick = () => {
    window.launcher.startServer();

    hideQrCode();

    status.textContent =
      "● 서버 시작 중…";

    status.style.color =
      "#FFB23D";

    cloud.textContent =
      "Cloudflare 연결 준비 중…";

    cloud.style.color =
      "#FFB23D";

    url.textContent =
      "링크 생성 준비 중…";

    if (people) {
      people.textContent =
        "서버 연결 대기 중";

      people.style.color =
        "#FFB23D";
    }

    startStatusPolling();
  };
}

if (stopButton) {
  stopButton.onclick = () => {
    window.launcher.stopServer();

    hideQrCode();

    status.textContent =
      "● 서버 종료 중…";

    status.style.color =
      "#FFB23D";

    cloud.textContent =
      "Cloudflare 연결 종료 중…";

    cloud.style.color =
      "#FFB23D";
  };
}

if (openButton) {
  openButton.onclick = () => {
    window.launcher.openQuiz();
  };
}

if (saveQrButton) {
  saveQrButton.onclick = () => {
    saveQrCode();
  };
}

if (backupButton) {
  backupButton.onclick =
    async () => {
      if (dataOperationRunning) {
        return;
      }

      setDataButtonsDisabled(true);

      backupStatus.textContent =
        "백업을 시작합니다…";

      backupStatus.style.color =
        "#FFB23D";

      try {
        const result =
          await window.launcher.backupData();

        if (result?.success) {
          backupStatus.textContent =
            `백업 완료
${
              result.filePath || ""
            }`;

          backupStatus.style.color =
            "#C6FF3D";

          return;
        }

        if (result?.canceled) {
          backupStatus.textContent =
            "백업이 취소되었습니다.";

          backupStatus.style.color =
            "#8A8DB3";

          return;
        }

        backupStatus.textContent =
          `백업 실패
${
            result?.message ||
            "알 수 없는 오류"
          }`;

        backupStatus.style.color =
          "#FF5C7A";
      } catch (error) {
        backupStatus.textContent =
          `백업 실패
${
            error.message
          }`;

        backupStatus.style.color =
          "#FF5C7A";
      } finally {
        setDataButtonsDisabled(false);
      }
    };
}

if (restoreButton) {
  restoreButton.onclick =
    async () => {
      if (dataOperationRunning) {
        return;
      }

      setDataButtonsDisabled(true);

      backupStatus.textContent =
        "복원을 준비하고 있습니다…";

      backupStatus.style.color =
        "#FFB23D";

      try {
        const result =
          await window.launcher.restoreData();

        if (result?.success) {
          backupStatus.textContent =
            "데이터 복원이 완료되었습니다.";

          backupStatus.style.color =
            "#C6FF3D";

          return;
        }

        if (result?.canceled) {
          backupStatus.textContent =
            "복원이 취소되었습니다.";

          backupStatus.style.color =
            "#8A8DB3";

          return;
        }

        backupStatus.textContent =
          `복원 실패
${
            result?.message ||
            "알 수 없는 오류"
          }`;

        backupStatus.style.color =
          "#FF5C7A";
      } catch (error) {
        backupStatus.textContent =
          `복원 실패
${
            error.message
          }`;

        backupStatus.style.color =
          "#FF5C7A";
      } finally {
        setDataButtonsDisabled(false);
      }
    };
}

window.launcher.onServerStarting(
  () => {
    status.textContent =
      "● 서버 시작 중…";

    status.style.color =
      "#FFB23D";
  }
);

window.launcher.onServerStarted(
  () => {
    status.textContent =
      "● 서버 실행 중";

    status.style.color =
      "#C6FF3D";

    startStatusPolling();
  }
);

window.launcher.onCloudflareUrl(
  async (link) => {
    cloud.textContent =
      "Cloudflare 연결 완료";

    cloud.style.color =
      "#C6FF3D";

    url.textContent = link;

    await showQrCode(link);

    navigator.clipboard
      .writeText(link)
      .then(() => {
        console.log(
          "Cloudflare 링크 자동 복사 완료"
        );
      })
      .catch((error) => {
        console.error(
          "링크 자동 복사 실패:",
          error
        );
      });
  }
);

window.launcher.onServerError(
  (message) => {
    stopStatusPolling();
    hideQrCode();

    status.textContent =
      "● 서버 실행 실패";

    status.style.color =
      "#FF5C7A";

    cloud.textContent =
      "Cloudflare 연결 안 됨";

    cloud.style.color =
      "#FFB23D";

    url.textContent = message;

    if (people) {
      people.textContent =
        "참가자 0명";

      people.style.color =
        "#F2F3FF";
    }

    alert(message);
  }
);

window.launcher.onServerStopped(
  () => {
    setStoppedUi();
  }
);

window.launcher.onBackupStatus(
  (message) => {
    if (!backupStatus) {
      return;
    }

    // 줄바꿈은 CSS(white-space: pre-line)가 처리 → HTML로 바꿀 필요 없음
    backupStatus.textContent =
      String(message);

    backupStatus.style.color =
      "#FFB23D";
  }
);

// ── 자동 업데이트 ─────────────────────────
let currentUpdate = { status: "idle" };

// [업데이트 받기] 버튼: 새 버전이 있을 때만 밝게 활성화
const updateGetButton = document.querySelector(".update-get");

// 내가 직접 [업데이트 확인]을 눌렀는지 (눌렀는데 새 버전이 없으면 "업데이트 없음"을 알려주기 위해)
let userCheckedUpdate = false;
let noUpdateTimer = null;

function renderUpdate(state) {
  currentUpdate = state || { status: "idle" };

  if (!updateText || !updateButton || !updateGetButton) {
    return;
  }

  const s = currentUpdate.status;

  // "업데이트 없음"을 보여주던 중에 새 버전 소식이 오면 바로 지움
  if (noUpdateTimer && s !== "latest" && s !== "dev") {
    clearTimeout(noUpdateTimer);
    noUpdateTimer = null;
    updateButton.classList.remove("update-flash");
  }

  const texts = {
    idle: "업데이트를 확인하지 않았습니다.",
    dev: "개발 모드에서는 업데이트를 확인하지 않습니다.",
    checking: "새 버전을 확인하는 중…",
    latest: "최신 버전을 사용 중입니다.",
    available: `새 버전 v${currentUpdate.version}이 있습니다. [업데이트 받기]를 누르세요.`,
    downloading: `내려받는 중… ${currentUpdate.percent || 0}%`,
    ready: `v${currentUpdate.version} 준비 완료. [지금 설치하고 재시작]을 누르면 런처가 다시 시작됩니다.`,
    error: `업데이트 확인 실패: ${currentUpdate.error || "인터넷 연결을 확인하세요."}`,
  };

  // 새 버전이 있으면 릴리스에 적은 "바뀐 점"도 함께 표시
  const notes = (s === "available" || s === "ready") && currentUpdate.notes ? `\n바뀐 점: ${currentUpdate.notes.trim()}` : "";
  updateText.textContent = (texts[s] || texts.idle) + notes;

  // [업데이트 확인]: 확인 중·내려받는 중만 빼고 항상 누를 수 있음
  // (새 버전이 있는데 [업데이트 받기]가 켜지지 않았을 때 다시 확인하는 용도)
  updateButton.disabled = s === "checking" || s === "downloading";
  if (!noUpdateTimer) updateButton.textContent = s === "checking" ? "확인 중…" : "업데이트 확인";

  // [업데이트 받기]: 새 버전이 있거나 설치 준비가 됐을 때만 밝게 활성화
  const hasUpdate = s === "available" || s === "ready";
  updateGetButton.disabled = !hasUpdate;
  updateGetButton.classList.toggle("update-new", hasUpdate);
  updateGetButton.textContent =
    s === "ready" ? "지금 설치하고 재시작" : s === "downloading" ? `내려받는 중… ${currentUpdate.percent || 0}%` : "업데이트 받기";

  // 직접 확인했는데 새 버전이 없으면 "업데이트 없음" 알림
  if (userCheckedUpdate && s !== "checking") {
    userCheckedUpdate = false;
    if (s === "latest" || s === "dev") showNoUpdate();
  }
}

function showNoUpdate() {
  clearTimeout(noUpdateTimer);
  updateButton.textContent = "업데이트 없음";
  updateButton.classList.add("update-flash");
  noUpdateTimer = setTimeout(() => {
    noUpdateTimer = null;
    updateButton.classList.remove("update-flash");
    renderUpdate(currentUpdate);
  }, 2500);
}

if (updateButton) {
  updateButton.onclick = async () => {
    userCheckedUpdate = true;
    const state = await window.launcher.checkUpdate();
    // 개발 모드처럼 상태 알림이 따로 오지 않는 경우에도 결과를 화면에 반영
    if (state && userCheckedUpdate) renderUpdate(state);
  };
}

if (updateGetButton) {
  updateGetButton.onclick = async () => {
    if (currentUpdate.status === "available") {
      await window.launcher.downloadUpdate();
      return;
    }

    if (currentUpdate.status === "ready") {
      const ok = confirm(
        "서버를 종료하고 업데이트를 설치합니다.\n진행 중인 게임이 있다면 끝난 뒤에 설치하세요.\n\n지금 설치할까요?"
      );

      if (ok) {
        await window.launcher.installUpdate();
      }
    }
  };
}

if (dataFolderButton) {
  dataFolderButton.onclick = () => {
    window.launcher.openDataFolder();
  };
}

window.launcher.onUpdateStatus(renderUpdate);

// ── 문제 폴더 ─────────────────────────────
const setsDirEl = document.getElementById("setsDir");
const setsStatusEl = document.getElementById("setsStatus");
const setsOpenButton = document.querySelector(".sets-open");
const setsChangeButton = document.querySelector(".sets-change");

if (setsOpenButton) {
  setsOpenButton.onclick = () => window.launcher.openSetsFolder();
}

if (setsChangeButton) {
  setsChangeButton.onclick = async () => {
    setsChangeButton.disabled = true;
    try {
      const result = await window.launcher.chooseSetsFolder();
      if (setsDirEl) setsDirEl.textContent = result.setsDir;
      if (setsStatusEl && result.error) setsStatusEl.textContent = result.error;
      if (setsStatusEl && result.changed) {
        setsStatusEl.textContent = result.restarted
          ? "문제 폴더를 바꾸고 서버를 다시 시작했어요."
          : "문제 폴더를 바꿨어요. 서버를 시작하면 적용돼요.";
      }
    } finally {
      setsChangeButton.disabled = false;
    }
  };
}

window.launcher.getAppInfo().then((info) => {
  if (versionEl) {
    versionEl.textContent = `v${info.version}`;
  }

  if (setsDirEl) {
    setsDirEl.textContent = info.setsDir;
  }

  renderUpdate(info.update);
});

// 서버가 이미 켜져 있을 가능성 확인
fetchLauncherStatus();
// ── 관리자 PIN 새로 만들기 ─────────────────
const pinNewButton = document.querySelector(".pin-new");
const pinStatusEl = document.getElementById("pinStatus");

if (pinNewButton) {
  pinNewButton.onclick = async () => {
    const ok = confirm(
      "관리자 PIN을 새로 만들까요?\n\n예전 PIN으로 관리자가 된 다른 기기(태블릿·휴대폰)는 관리자에서 풀리고, 새 PIN을 다시 입력해야 해요.\n이 PC에서 연 화면과 진행 중인 게임은 그대로예요."
    );
    if (!ok) return;

    pinNewButton.disabled = true;
    try {
      const result = await window.launcher.regeneratePin();
      if (!result?.success) {
        if (pinStatusEl) pinStatusEl.textContent = result?.message || "PIN을 바꾸지 못했어요.";
        return;
      }
      if (adminPinEl) adminPinEl.textContent = result.pin;
      if (pinStatusEl) {
        pinStatusEl.textContent =
          result.revoked > 0
            ? `새 PIN으로 바꿨어요. 다른 기기 관리자 ${result.revoked}명이 관리자에서 풀렸어요.`
            : "새 PIN으로 바꿨어요.";
      }
    } finally {
      pinNewButton.disabled = false;
    }
  };
}
