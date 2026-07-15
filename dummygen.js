#!/usr/bin/env node
/**
 * dummygen.js
 * - 확장자, 용량 입력
 * - 이미지 확장자일 경우 가로/세로, 랜덤 이미지 API를 반영하고
 *   우측 하단에 파일 이름을 합성한 뒤, 패딩을 추가해 정확한 용량으로 생성
 * - xlsx는 실제 엑셀 파일로 생성하고 필요하면 더미 데이터를 추가해 용량 맞춤
 *
 * 사용:
 *   node dummygen.js
 *
 * 패키징 (윈도우 exe):
 *   npm i -g pkg
 *   pkg dummygen.js --targets node18-win-x64
 */

const fs = require("fs");
const path = require("path");
const inquirer = require("inquirer");
const sharp = require("sharp"); // 설치 필요: npm install sharp
const ExcelJS = require("exceljs");
const crypto = require("crypto");

/**
 * 텍스트 또는 일반 더미 파일 생성 (스트림 방식)
 */
async function createTxtFile(filePath, sizeBytes) {
  return new Promise((resolve, reject) => {
    const stream = fs.createWriteStream(filePath);
    let written = 0;
    const chunkSize = 1024 * 1024; // 1MB
    const chunk = Buffer.alloc(chunkSize, 0);

    function write() {
      let ok = true;
      while (written < sizeBytes && ok) {
        const remaining = sizeBytes - written;
        const toWrite =
          remaining >= chunkSize ? chunk : Buffer.alloc(remaining, 0);
        ok = stream.write(toWrite);
        written += toWrite.length;
      }
      if (written >= sizeBytes) {
        stream.end();
      } else {
        stream.once("drain", write);
      }
    }
    stream.on("finish", resolve);
    stream.on("error", reject);
    write();
  });
}

/**
 * 용량 문자열을 바이트 단위 정수로 파싱 (예: 10MB -> 10485760)
 */
function parseSizeToBytes(sizeStr) {
  const s = String(sizeStr).trim().toUpperCase();
  const m = s.match(/^([\d,.]+)\s*(B|KB|MB|GB)?$/);
  if (!m) throw new Error("사이즈 포맷이 잘못되었습니다. 예: 10MB, 512KB, 100");
  const num = parseFloat(m[1].replace(",", ""));
  const unit = m[2] || "B";
  const mul = { B: 1, KB: 1024, MB: 1024 ** 2, GB: 1024 ** 3 }[unit];
  return Math.round(num * mul);
}

/**
 * [핵심 기능] API 이미지 가져오기 -> 파일명 합성 -> 용량 맞춤 저장
 */
async function createRandomImageWithWatermark(
  filePath,
  width,
  height,
  format,
  targetSizeBytes,
) {
  const normalizedFormat =
    format.toLowerCase() === "jpg" ? "jpeg" : format.toLowerCase();
  const fileName = path.basename(filePath); // 합성할 파일 이름 추출

  // 1. Picsum API를 통해 지정된 크기의 랜덤 이미지 다운로드
  const randomImageUrl = `https://picsum.photos/${width}/${height}`;
  const response = await fetch(randomImageUrl);
  if (!response.ok) {
    throw new Error(`이미지 다운로드 실패 (상태 코드: ${response.status})`);
  }
  const arrayBuffer = await response.arrayBuffer();
  const inputBuffer = Buffer.from(arrayBuffer);

  // 2. [추가] 이미지 크기에 맞춘 동적 텍스트(SVG) 생성 로직
  // 글자 크기는 너비의 5%로 설정하되, 너무 작거나 크지 않게 제한 (최소 20px, 최대 100px)
  const fontSize = Math.max(20, Math.min(100, Math.floor(width * 0.05)));

  // 텍스트 가독성을 위해 그림자(필터) 효과가 포함된 SVG 생성
  const svgText = `
    <svg width="${width}" height="${height}">
      <style>
        .title { fill: white; font-size: ${fontSize}px; font-weight: bold; font-family: sans-serif; }
        .shadow { fill: black; font-size: ${fontSize}px; font-weight: bold; font-family: sans-serif; opacity: 0.7; }
      </style>
      <defs>
        <filter id="flood" x="0" y="0" width="100%" height="100%">
          <feFlood flood-color="black" flood-opacity="0.5"/>
          <feComposite in="SourceGraphic" operator="over"/>
        </filter>
      </defs>
      <!-- 우측 하단 배치를 위한 좌표 계산 (여백 포함) -->
      <text x="${width - fontSize * 0.6}" y="${height - fontSize * 0.7}" text-anchor="end" class="shadow" dy="${fontSize * 0.05}">${fileName}</text>
      <text x="${width - fontSize * 0.6}" y="${height - fontSize * 0.7}" text-anchor="end" class="title">${fileName}</text>
    </svg>
  `;

  // 3. Sharp로 이미지 크기 조정 및 텍스트 합성
  let imagePipeline = sharp(inputBuffer)
    .resize(width, height) // 1차 API 크기가 맞더라도 강제 확인
    .composite([
      {
        input: Buffer.from(svgText), // SVG 텍스트를 버퍼로 변환하여 합성
        blend: "over", // 원본 위에 덮어쓰기
      },
    ]);

  if (normalizedFormat === "jpeg") {
    imagePipeline = imagePipeline.jpeg({ quality: 90 });
  } else if (normalizedFormat === "png") {
    imagePipeline = imagePipeline.png({ compressionLevel: 6 });
  }

  // 합성이 완료된 이미지 버퍼 생성
  const processedImageBuffer = await imagePipeline.toBuffer();
  const currentSize = processedImageBuffer.length;

  let finalBuffer;
  if (currentSize > targetSizeBytes) {
    console.warn(
      `\n   [주의] 합성된 이미지 자체 용량(${currentSize}B)이 설정값(${targetSizeBytes}B)을 초과했습니다. 그대로 저장합니다.`,
    );
    finalBuffer = processedImageBuffer;
  } else {
    // 4. 목표 용량과의 오차 바이트만큼 패딩 바이트 생성 후 병합
    const paddingSize = targetSizeBytes - currentSize;
    const paddingBuffer = crypto.randomBytes(paddingSize);
    finalBuffer = Buffer.concat([processedImageBuffer, paddingBuffer]);
  }

  // 5. 저장
  fs.writeFileSync(filePath, finalBuffer);
}

/**
 * 엑셀 더미 데이터 생성 및 저장
 */
async function createXlsxWithSize(filePath, sizeBytes) {
  const workbook = new ExcelJS.Workbook();
  const sheet = workbook.addWorksheet("Sheet1");

  console.log("   ▶ 랜덤 데이터 생성 중...");
  const randomBytes = crypto.randomBytes(sizeBytes);
  const randomText = randomBytes.toString("hex");

  sheet.getCell("A1").value = randomText;

  console.log("   ▶ 엑셀 파일 압축 및 저장 중...");
  const buffer = await workbook.xlsx.writeBuffer();

  fs.writeFileSync(filePath, buffer);
}

function isImageExt(ext) {
  const e = ext.toLowerCase();
  return ["png", "jpg", "jpeg"].includes(e);
}

async function main() {
  const answers = await inquirer.prompt([
    {
      name: "ext",
      message: "파일 확장자 (예: txt, xlsx, png, jpg):",
      validate: (v) => !!v || "입력 필요",
    },
    {
      name: "size",
      message: "원하는 파일 용량 (예: 10MB, 512KB):",
      validate: (v) => !!v || "입력 필요",
    },
    {
      name: "filename",
      message: "파일명 (루프 생성 시 {n} 사용 가능)",
      default: "dummy",
    },
    {
      name: "count",
      message: "몇 개 생성할까요?",
      default: "1",
      validate: (v) =>
        (Number.isInteger(Number(v)) && Number(v) >= 1) || "숫자 입력",
    },
  ]);

  const ext = answers.ext.replace(/^\./, "").toLowerCase();
  const sizeBytes = answers.size ? parseSizeToBytes(answers.size) : 0;
  const filenameTemplate = answers.filename;
  const count = parseInt(answers.count, 10);

  let imgDim = null;
  if (isImageExt(ext)) {
    const imgAnswers = await inquirer.prompt([
      {
        name: "width",
        message: "이미지 너비(px):",
        default: "1920",
        validate: (v) =>
          (Number.isInteger(Number(v)) && Number(v) > 0) || "양의 정수 입력",
      },
      {
        name: "height",
        message: "이미지 높이(px):",
        default: "1080",
        validate: (v) =>
          (Number.isInteger(Number(v)) && Number(v) > 0) || "양의 정수 입력",
      },
    ]);
    imgDim = {
      width: parseInt(imgAnswers.width, 10),
      height: parseInt(imgAnswers.height, 10),
      format: ext.toLowerCase(),
    };
  }

  // 기본 바탕화면 경로 (사용 중인 환경에 맞추어 조절 가능)
  // 예: process.env.USERPROFILE + "\\Desktop"
  const baseDir = "C:\\Users\\user\\Desktop";

  // 생성 루프
  for (let i = 1; i <= count; i++) {
    const fname = filenameTemplate.includes("{n}")
      ? filenameTemplate.replace("{n}", String(i))
      : count === 1
        ? filenameTemplate
        : `${filenameTemplate}${i}`;
    const outPath = path.join(baseDir, `${fname}.${ext}`);
    console.log(`-> 생성중: ${outPath} (목표: ${sizeBytes} bytes)`);

    try {
      if (isImageExt(ext)) {
        // [수정된 함수 호출] API 이미지 다운로드 + 파일명 합성 + 용량 패딩 처리
        await createRandomImageWithWatermark(
          outPath,
          imgDim.width,
          imgDim.height,
          imgDim.format,
          sizeBytes,
        );
        console.log(
          `   이미지 생성 완료: ${outPath} (${fs.statSync(outPath).size} bytes)`,
        );
      } else if (ext === "xlsx") {
        await createXlsxWithSize(outPath, sizeBytes);
        console.log(
          `   xlsx 생성 완료: ${outPath} (${fs.statSync(outPath).size} bytes)`,
        );
      } else {
        await createTxtFile(outPath, sizeBytes);
        console.log(
          `   더미 파일 생성 완료: ${outPath} (${fs.statSync(outPath).size} bytes)`,
        );
      }
    } catch (err) {
      console.error("   오류 발생:", err.message || err);
    }
  }

  console.log("완료.");
}

main().catch((err) => {
  console.error("치명적 오류:", err);
  process.exit(1);
});
