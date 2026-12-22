import { Button, Checkbox, FormControl, FormLabel, Input, InputGroup, Link, useToast } from "@chakra-ui/react";
import { useRef, useState } from "react";

import authApi from "../api/authApi";
import EmailHint from "../components/EmailHint";
import { Link as RouterLink, useNavigate } from "../../../shared/runtime/router";
// import { deleteCurrentUser } from "../utils/auth";
import { useAuth } from "../context/AuthContext";
import { getErrorMessage } from "../../../shared/utils/error";
import ForgotPasswordModal from "../components/ForgotPasswordModal";

function Login() {
  const [show, setShow] = useState<boolean>(false);
  const [email, setEmail] = useState<string>("");
  const [emailLeft, setEmailLeft] = useState(false);
  const [password, setPassword] = useState<string>("");
  const [saveme, setSaveme] = useState<boolean>(false);
  const [loading, setLoading] = useState<boolean>(false);
  const [forgotOpen, setForgotOpen] = useState(false);

  const navigate = useNavigate();
  const toast = useToast();
  const { login } = useAuth();

  function handleClick() {
    setShow(!show);
  }

  function handleSaveme() {
    setSaveme(!saveme);
  }

  // Enter and a click in the same moment both see loading=false; a ref stops the second request
  // (it came back "already exists" for the account the first one had just made).
  const submitting = useRef(false);
  const handlesubmit = async () => {
    if (submitting.current) return;
    submitting.current = true;
    try {
      setLoading(true);

      const mail = email.trim();
      const pass = password; // as typed (the server also tries it trimmed, for older accounts)

      if (mail === "" || pass === "") {
        throw new Error("Enter your email and password.");
      }

      const datas = await authApi.userLogin(mail, pass);

      // Clear any old user
      // deleteCurrentUser();

      // Save user/token
      login(datas.userdata, datas.accessToken, datas.refreshToken, saveme);

      // Success toast
      toast({
        title: "Login successful",
        description: "Welcome back to RoninArc.",
        status: "success",
        duration: 3000,
        isClosable: true,
      });

      navigate("/");
    } catch (error: unknown) {
      toast({
        title: "Login failed",
        description: getErrorMessage(error),
        status: "error",
        duration: 7000,
        isClosable: true,
      });
    } finally {
      submitting.current = false;
      setLoading(false);
    }
  };

  // A hint appearing as a field loses focus would push these away from under the pointer.
  const keepFocus = (e: React.MouseEvent) => e.preventDefault();

  return (
    <>
      <h1>Welcome back, Ronin</h1>

      {/* Enter in any field submits, like a normal login form. */}
      <div className="auth-form" onKeyDown={(e) => { if (e.key === "Enter" && !loading && (e.target as HTMLElement).tagName !== "BUTTON") handlesubmit(); }}>
        <FormControl>
          <FormLabel>Email</FormLabel>
          <Input
            type="email"
            placeholder="you@example.com"
            autoComplete="email"
            value={email}
            onBlur={() => setEmailLeft(true)}
            onChange={(e) => setEmail(e.target.value)}
          />
          <EmailHint email={email} left={emailLeft} />
        </FormControl>

        <FormControl>
          <FormLabel>Password</FormLabel>
          <InputGroup>
            <Input
              className="has-eye"
              type={show ? "text" : "password"}
              placeholder="Enter your password"
              autoComplete="current-password"
              value={password}
              onChange={(e) => setPassword(e.target.value)}
            />
            <Button
                variant="unstyled"
                className="auth-eye"
                aria-label={show ? "Hide password" : "Show password"}
                aria-pressed={show}
                onClick={handleClick}
              >
                {show ? "Hide" : "Show"}
              </Button>
          </InputGroup>
        </FormControl>

        <div className="auth-row" onMouseDown={keepFocus}>
          <Checkbox colorScheme="purple" checked={saveme} onChange={handleSaveme}>
            Remember me
          </Checkbox>
          <Link as="button" type="button" className="auth-link" onClick={() => setForgotOpen(true)}>
            Forgot password?
          </Link>
        </div>

        <Button variant="unstyled" className="auth-go" onMouseDown={keepFocus} onClick={handlesubmit} isLoading={loading} loadingText="Logging in...">
          Log in
        </Button>
      </div>

      <p className="auth-swap" onMouseDown={keepFocus}>
        New to RoninArc?{" "}
        <Link as={RouterLink} to="/signup" className="auth-link">
          Sign up
        </Link>
      </p>

      <ForgotPasswordModal isOpen={forgotOpen} onClose={() => setForgotOpen(false)} />
    </>
  );
}

export default Login;
