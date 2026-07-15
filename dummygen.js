#!/usr/bin/env node
/**
 * dummygen.js
 * - 확장자, 용량 입력
 * - 이미지 확장자일 경우 가로/세로, 랜덤 이미지 API를 반영하여 용량 맞춤 생성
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
const sharp = require("sharp");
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
 * [핵심 추가] API를 통해 랜덤 이미지를 가져오고, 크기 조정 후 정확한 용량(패딩)으로 이미지 저장
 */
async function createRandomImage(
  filePath,
  width,
  height,
  format,
  targetSizeBytes,
) {
  const normalizedFormat =
    format.toLowerCase() === "jpg" ? "jpeg" : format.toLowerCase();

  // 1. Picsum API를 통해 지정된 크기의 랜덤 이미지 다운로드
  const randomImageUrl = `https://picsum.photos/${width}/${height}`;
  const response = await fetch(randomImageUrl);
  if (!response.ok) {
    throw new Error(`이미지 다운로드 실패 (상태 코드: ${response.status})`);
  }

  const arrayBuffer = await response.arrayBuffer();
  const inputBuffer = Buffer.from(arrayBuffer);

  // 2. Sharp로 이미지 크기 및 포맷 재정렬
  let imagePipeline = sharp(inputBuffer).resize(width, height);

  if (normalizedFormat === "jpeg") {
    imagePipeline = imagePipeline.jpeg({ quality: 90 });
  } else if (normalizedFormat === "png") {
    imagePipeline = imagePipeline.png({ compressionLevel: 6 });
  }

  const processedImageBuffer = await imagePipeline.toBuffer();
  const currentSize = processedImageBuffer.length;

  let finalBuffer;
  if (currentSize > targetSizeBytes) {
    console.warn(
      `\n   [주의] 생성된 이미지 자체 용량(${currentSize}B)이 설정값(${targetSizeBytes}B)을 초과했습니다. 품질 저하 없이 그대로 저장합니다.`,
    );
    finalBuffer = processedImageBuffer;
  } else {
    // 3. 목표 용량과의 오차 바이트만큼 암호학적 난수 바이트(패딩) 생성 후 병합
    const paddingSize = targetSizeBytes - currentSize;
    const paddingBuffer = crypto.randomBytes(paddingSize);
    finalBuffer = Buffer.concat([processedImageBuffer, paddingBuffer]);
  }

  // 4. 저장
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
      // 이미지 확장자 여부와 관계없이 용량을 무조건 물어보도록 수정했습니다.
      name: "size",
      message: "원하는 파일 용량 (예: 10MB, 512KB):",
      validate: (v) => !!v || "입력 필요",
    },
    {
      name: "filename",
      message: "파일명",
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
        default: "800",
        validate: (v) =>
          (Number.isInteger(Number(v)) && Number(v) > 0) || "양의 정수 입력",
      },
      {
        name: "height",
        message: "이미지 높이(px):",
        default: "600",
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
        // [수정] 이제 흰 배경이 아니라 API를 사용해 고유하고 정확한 크기/용량을 갖춘 이미지를 다운로드 및 패딩하여 저장합니다.
        await createRandomImage(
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
