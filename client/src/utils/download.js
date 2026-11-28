// 서버가 보내준 파일(base64)을 브라우저에서 바로 내려받기 (결과 엑셀, 문제 세트 양식)
export function downloadBase64(fileName, base64, type = "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet") {
  const bytes = Uint8Array.from(atob(base64), (c) => c.charCodeAt(0));
  const url = URL.createObjectURL(new Blob([bytes], { type }));
  const link = document.createElement("a");
  link.href = url;
  link.download = fileName;
  document.body.appendChild(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}
