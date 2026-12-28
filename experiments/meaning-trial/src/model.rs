//! multilingual-e5-small, quantized, on the processor only. The files are
//! put in `model/` by hand; see README.md. NEVER RUN: the machine this was
//! written on could not download the model.
use std::path::Path;
use std::time::Instant;

use sha2::{Digest, Sha256};
use tokenizers::Tokenizer;
use tract_onnx::prelude::*;

/// The model reads no more tokens than this.
const TOKENS: usize = 512;

pub struct Model {
    tokenizer: Tokenizer,
    plan: TypedRunnableModel<TypedModel>,
    inputs: Vec<String>,
}

type Failed = Box<dyn std::error::Error + Send + Sync>;

impl Model {
    pub fn load(folder: &Path) -> Result<Self, Failed> {
        let from = Instant::now();
        let file = folder.join("model.onnx");
        let bytes = std::fs::read(&file).map_err(|e| format!("{}: {e}", file.display()))?;
        println!(
            "model.onnx: {} bytes, sha256 {:x}",
            bytes.len(),
            Sha256::digest(&bytes)
        );
        drop(bytes);
        let tokenizer = Tokenizer::from_file(folder.join("tokenizer.json"))?;
        let graph = tract_onnx::onnx().model_for_path(&file)?;
        let inputs = graph
            .input_outlets()?
            .iter()
            .map(|outlet| graph.node(outlet.node).name.clone())
            .collect();
        let plan = graph.into_optimized()?.into_runnable()?;
        println!("loaded in {:?}", from.elapsed());
        Ok(Self {
            tokenizer,
            plan,
            inputs,
        })
    }

    /// The vector of `text`, of length 1. `prefix` is "query: " or
    /// "passage: ", which the model was trained with.
    pub fn vector(&self, prefix: &str, text: &str) -> Result<Vec<f32>, Failed> {
        let encoded = self.tokenizer.encode(format!("{prefix}{text}"), true)?;
        let mut ids: Vec<i64> = encoded.get_ids().iter().map(|id| i64::from(*id)).collect();
        if ids.len() > TOKENS {
            let end = ids[ids.len() - 1];
            ids.truncate(TOKENS - 1);
            ids.push(end);
        }
        let count = ids.len();
        let row = |values: Vec<i64>| -> TractResult<TValue> {
            Ok(Tensor::from_shape(&[1, count], &values)?.into())
        };
        let inputs = self
            .inputs
            .iter()
            .map(|name| match name.as_str() {
                "input_ids" => row(ids.clone()),
                "attention_mask" => row(vec![1; count]),
                _ => row(vec![0; count]),
            })
            .collect::<TractResult<TVec<TValue>>>()?;
        let out = self.plan.run(inputs)?;
        let hidden = out[0].to_array_view::<f32>()?;
        let width = hidden.shape()[2];
        // One text at a time has no padding, so the mean is over every token.
        let mut mean = vec![0.0_f32; width];
        for token in 0..count {
            for (at, sum) in mean.iter_mut().enumerate() {
                *sum += hidden[[0, token, at]];
            }
        }
        let length = mean
            .iter()
            .map(|v| v * v)
            .sum::<f32>()
            .sqrt()
            .max(f32::EPSILON);
        Ok(mean.into_iter().map(|v| v / length).collect())
    }
}
