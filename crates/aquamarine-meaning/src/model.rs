//! multilingual-e5-small, quantised, on the processor only.
use std::fs::File;
use std::path::Path;

use sha2::{Digest, Sha256};
use tokenizers::{Tokenizer, TruncationParams};
use tract_onnx::prelude::*;

/// The model reads no more tokens than this; the rest of a text is left out.
const TOKENS: usize = 512;
/// The numbers in a vector.
const WIDTH: usize = 384;

pub struct Model {
    /// Changes with either file. Vectors of different models can't be compared.
    pub name: String,
    tokenizer: Tokenizer,
    plan: TypedRunnableModel<TypedModel>,
    inputs: Vec<String>,
}

impl Model {
    /// Reads model.onnx and tokenizer.json, which must match SHA256SUMS in
    /// the same folder: a model with a few wrong bytes can still load, and
    /// then gives wrong vectors.
    pub fn load(folder: &Path) -> Result<Self, String> {
        let list = folder.join("SHA256SUMS");
        let sums = std::fs::read_to_string(&list)
            .map_err(|e| format!("cannot read {}: {e}", list.display()))?;
        let mut both = Sha256::new();
        for name in ["model.onnx", "tokenizer.json"] {
            let path = folder.join(name);
            let mut sha = Sha256::new();
            File::open(&path)
                .and_then(|mut file| std::io::copy(&mut file, &mut sha))
                .map_err(|e| format!("cannot read {}: {e}", path.display()))?;
            let line = format!("{:x}  {name}", sha.finalize());
            if !sums.lines().any(|known| known == line) {
                return Err(format!(
                    "{} is damaged: it doesn't match SHA256SUMS",
                    path.display()
                ));
            }
            both.update(line);
        }
        let mut model = Self::read(folder).map_err(|e| format!("cannot load the model: {e}"))?;
        model.name = format!("multilingual-e5-small:{:x}", both.finalize());
        // The start and end of a text, with nothing in it.
        model
            .run(&[0, 2])
            .map_err(|e| format!("the model doesn't work: {e:#}"))?
            .ok_or("the model doesn't give a vector of the right size")?;
        Ok(model)
    }

    fn read(folder: &Path) -> Result<Self, Box<dyn std::error::Error + Send + Sync>> {
        let mut tokenizer = Tokenizer::from_file(folder.join("tokenizer.json"))?;
        tokenizer.with_padding(None);
        tokenizer.with_truncation(Some(TruncationParams {
            max_length: TOKENS,
            ..Default::default()
        }))?;
        let graph = tract_onnx::onnx().model_for_path(folder.join("model.onnx"))?;
        let inputs = graph
            .input_outlets()?
            .iter()
            .map(|outlet| graph.node(outlet.node).name.clone())
            .collect();
        Ok(Self {
            name: String::new(),
            tokenizer,
            plan: graph.into_optimized()?.into_runnable()?,
            inputs,
        })
    }

    /// The vector of `text`, of length 1. `prefix` is "query: " or
    /// "passage: ", which the model was trained with. The error says nothing
    /// of the text, as it is logged.
    pub fn vector(&self, prefix: &str, text: &str) -> Result<Vec<f32>, &'static str> {
        let encoded = self
            .tokenizer
            .encode(format!("{prefix}{text}"), true)
            .map_err(|_| "the tokenizer failed")?;
        let ids: Vec<i64> = encoded.get_ids().iter().map(|id| i64::from(*id)).collect();
        self.run(&ids)
            .map_err(|_| "the model failed")?
            .ok_or("the model gave something other than a vector")
    }

    fn run(&self, ids: &[i64]) -> TractResult<Option<Vec<f32>>> {
        let count = ids.len();
        let inputs = self
            .inputs
            .iter()
            .map(|name| {
                let row = match name.as_str() {
                    "input_ids" => ids.to_vec(),
                    "attention_mask" => vec![1; count],
                    "token_type_ids" => vec![0; count],
                    _ => return Err(TractError::msg("unknown input")),
                };
                Ok(Tensor::from_shape(&[1, count], &row)?.into())
            })
            .collect::<TractResult<TVec<TValue>>>()?;
        let out = self.plan.run(inputs)?;
        let hidden = out[0].to_array_view::<f32>()?;
        if hidden.shape() != [1, count, WIDTH] {
            return Ok(None);
        }
        // One text at a time has no padding, so every token counts.
        let mut vector = vec![0.0_f32; WIDTH];
        for (at, value) in hidden.iter().enumerate() {
            vector[at % WIDTH] += value;
        }
        let length = vector.iter().map(|v| v * v).sum::<f32>().sqrt();
        if !length.is_normal() {
            return Ok(None);
        }
        for value in &mut vector {
            *value /= length;
        }
        Ok(Some(vector))
    }
}
